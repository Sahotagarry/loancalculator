import type { Loan, ReconciliationRowInput, ReconciliationComparative } from "@workspace/api-client-react";
import { format, parseISO, subYears } from "date-fns";
import { assetSupport, withAssetComparative } from "./asset-support";
import { buildLoanSummary, hydrateLinkedAgreementPredecessors, isOperatingLeaseLoan, capitalLeaseChangeImpacts } from "./aspe-utils";
import { getFiscalYear, getFyEndParts } from "./fiscal";

export const RECONCILIATION_SIGN_CONVENTION = "Debits are positive; credits are negative. Difference = application − engagement file. Positive differences are debits; negative differences are credits. Blank means not supplied, never zero. Only the application's supported financing and related assets are in scope.";
export interface ReconciliationSupportRow {
  key: string; group: string; population: string; lender: string; label: string; metric: string;
  amount: number | null; support: { id: string; name: string }[]; issue: string | null;
  suggestedTreatment: ReconciliationRowInput["treatment"];
}
export interface ReconciliationEntry {
  id: string; memo: string; lines: { key: string; account: string; debit: number; credit: number }[]; assumptions: string[];
}
export const rounded = (n: number) => Math.round((n + Math.sign(n) * Number.EPSILON) * 100) / 100;
export function reconciliationDifference(row: ReconciliationSupportRow, input?: ReconciliationRowInput): number | null {
  return row.amount == null || input?.amount == null ? null : rounded(row.amount - input.amount);
}
export function defaultReconciliationInput(row: ReconciliationSupportRow): ReconciliationRowInput {
  return { key: row.key, amount: null, accountNumber: "", accountName: row.label, sourceReference: "", explanation: "", treatment: row.suggestedTreatment };
}
const labels: Record<string, string> = {
  current: "Current liabilities", long_term: "Long-term liabilities", interest: "Interest expense",
  asset_cost: "Asset cost including non-depreciating land", accumulated: "Accumulated depreciation", depreciation: "Depreciation expense",
  settlement_cash: "Documented buyout cash paid (credit movement, not bank closing balance)",
};
/** Presentation only: persisted row/group keys must remain stable. */
export function reconciliationKeyLabel(key: string): string {
  const [population, ...parts] = key.split("|");
  const metric = parts.length > 1 ? labels[parts.at(-1)!] : undefined;
  if (metric) parts.pop();
  return [({ capital_leases: "Capital leases", loans: "Loans" }[population] ?? population.replaceAll("_", " ")),
    parts.join("|"), metric].filter(Boolean).join(" — ");
}
export function buildReconciliation(loans: Loan[], yearEnd: string, inputs: ReconciliationRowInput[], priorYear?: ReconciliationComparative) {
  const end = parseISO(yearEnd), priorEnd = format(subYears(end, 1), "yyyy-MM-dd");
  const { month, day } = getFyEndParts(yearEnd), fy = getFiscalYear(end, month, day);
  const hydrated = hydrateLinkedAgreementPredecessors(loans, loans).map(l => withAssetComparative(l, priorYear));
  const predecessorIds = new Set(hydrated.filter(l => l.modificationAssessment?.status === "confirmed" && l.modificationEffectiveDate! <= yearEnd).map(l => l.predecessorAgreementId));
  // External predecessors supply calculation context, never a second population.
  const targetFileId = loans[0]?.fileId;
  const population = hydrated.filter(l => l.fileId === targetFileId && !predecessorIds.has(l.id) && !isOperatingLeaseLoan(l) && l.startDate <= yearEnd);
  const rows: ReconciliationSupportRow[] = [], warnings: string[] = [];
  // One asset-bearing agreement cannot duplicate another asset in this
  // population. Do not force policy reassessment just to identify that asset.
  const singleAsset = population.filter(l => l.isCapitalLease || l.collateralType).length === 1;
  const groups = new Map<string, typeof population>();
  const assetOwners = new Map<string, { loan: typeof population[number]; signature: string; conflict: boolean }>();
  for (const loan of population) {
    const a = assetSupport(loan, yearEnd);
    if (!a.assetKey) continue;
    const signature = JSON.stringify([a.cost, a.landCost, a.nbv, a.accumulated, a.depreciation]);
    const prior = assetOwners.get(a.assetKey);
    if (prior) prior.conflict ||= prior.signature !== signature || prior.loan.isCapitalLease !== loan.isCapitalLease;
    else assetOwners.set(a.assetKey, { loan, signature, conflict: false });
  }
  for (const l of population) {
    const group = `${l.isCapitalLease ? "capital_leases" : "loans"}|${l.counterparty?.trim() || "Unassigned lender"}`;
    groups.set(group, [...(groups.get(group) ?? []), l]);
  }
  for (const [group, agreements] of groups) {
    const first = agreements[0], pop = first.isCapitalLease ? "Capital leases" : "Loans", lender = first.counterparty?.trim() || "Unassigned lender";
    const support = agreements.map(l => ({ id: l.id, name: l.name }));
    const values: Record<string, number | null> = { current: 0, long_term: 0, interest: 0 };
    const issues: Record<string, string[]> = {};
    let hasAsset = false, hasSettlement = false;
    const fail = (metrics: string[], reason: string) => metrics.forEach(m => { values[m] = null; (issues[m] ??= []).push(reason); });
    const add = (metric: string, value: number | null, reason: string) => {
      if (value == null) fail([metric], reason);
      else if (values[metric] !== null) values[metric] = (values[metric] ?? 0) + value;
    };
    for (const loan of agreements) {
      try {
        const summary = buildLoanSummary(loan, end, yearEnd);
        if (!summary || "monthlyStraightLineExpense" in summary) fail(["current", "long_term", "interest"], `${loan.name}: accounting schedule is unavailable.`);
        else {
          add("current", -summary.currentPortion, "");
          add("long_term", -summary.longTermPortion, "");
          add("interest", summary.yearlyInterest.find(r => r.fiscalYear === fy)?.amount ?? 0, "");
        }
        if (loan.isCapitalLease && loan.leaseChanges?.some(c => c.kind === "buyout" && c.effectiveDate > priorEnd && c.effectiveDate <= yearEnd)) {
          hasSettlement = true;
          const impacts = capitalLeaseChangeImpacts({ ...loan, leaseChanges: loan.leaseChanges.filter(c => c.effectiveDate <= yearEnd) });
          for (const impact of impacts.filter(i => i.change.kind === "buyout" && i.change.effectiveDate > priorEnd)) {
            const cash = impact.lines.filter(line => /cash|bank/i.test(line.account)).reduce((s, l) => s + l.debit - l.credit, 0);
            add("settlement_cash", cash, "");
          }
        }
      } catch (e) { fail(["current", "long_term", "interest"], `${loan.name}: ${e instanceof Error ? e.message : "calculation unavailable"}`); }
      if (!loan.isCapitalLease && !loan.collateralType) continue;
      hasAsset = true;
      const a = assetSupport(loan, yearEnd), owner = a.assetKey ? assetOwners.get(a.assetKey) : null;
      if (owner && !owner.conflict && owner.loan.id !== loan.id) {
        warnings.push(`${loan.name}: shared asset ${a.assetKey} counted only with ${owner.loan.name}, not once per facility.`);
        continue;
      }
      const assetMetrics = ["asset_cost", "accumulated", "depreciation"];
      if ((!a.assetKey && !singleAsset) || owner?.conflict) {
        fail(assetMetrics, `${loan.name}: ${owner?.conflict ? "shared asset values conflict" : "confirm a unique asset identity or the same shared-asset key before aggregation"}.`);
        continue;
      }
      add("asset_cost", a.cost != null && a.landCost != null && a.nbv != null ? a.cost + a.landCost : null, `${loan.name}: ${a.issues.join(" ")}`);
      add("accumulated", a.accumulated == null ? null : -a.accumulated, `${loan.name}: ${a.issues.join(" ")}`);
      add("depreciation", a.depreciation, `${loan.name}: ${a.issues.join(" ")}`);
      if (a.policyAdjustment) warnings.push(`${loan.name}: current-year policy reassessment changes NBV by ${rounded(a.policyAdjustment)}. This is separate from normal annual depreciation; document the accounting treatment.`);
    }
    const metrics = ["current", "long_term", "interest", ...(hasAsset ? ["asset_cost", "accumulated", "depreciation"] : []), ...(hasSettlement ? ["settlement_cash"] : [])];
    for (const metric of metrics) {
      const suggestedTreatment = metric === "current" || metric === "long_term" ? "balance_reclassification" : metric === "interest" ? "payment_interest" :
        metric === "asset_cost" ? "new_recognition" : metric === "settlement_cash" ? "settlement" : "depreciation";
      rows.push({ key: `${group}|${metric}`, group, population: pop, lender, metric, label: labels[metric],
        amount: values[metric] === null ? null : rounded(values[metric] ?? 0), support,
        issue: issues[metric]?.join(" ") ?? null, suggestedTreatment });
    }
  }
  const entries = proposeReconciliationEntries(rows, inputs);
  for (const input of inputs) if (!rows.some(row => row.key === input.key) && input.amount != null)
    warnings.push(`Saved account ${input.accountNumber || input.accountName} no longer matches the supported population. Retain its explanation and resolve the scope difference.`);
  return { rows, entries, warnings: [...new Set(warnings)] };
}

/** Entries are derived from differences once, never persisted or plugged. */
export function proposeReconciliationEntries(rows: ReconciliationSupportRow[], inputs: ReconciliationRowInput[]): ReconciliationEntry[] {
  const byKey = new Map(inputs.map(i => [i.key, i]));
  const sets = new Map<string, Array<{ row: ReconciliationSupportRow; input: ReconciliationRowInput; difference: number }>>();
  for (const row of rows) {
    const input = byKey.get(row.key), difference = reconciliationDifference(row, input);
    if (!input || difference == null || Math.abs(difference) < 0.005 || !input.accountNumber.trim() || !input.accountName.trim() || !input.sourceReference.trim()) continue;
    if (["unresolved", "already_recorded", "scope_difference"].includes(input.treatment)) continue;
    const key = `${row.group}|${input.treatment}`;
    sets.set(key, [...(sets.get(key) ?? []), { row, input, difference }]);
  }
  const entries: ReconciliationEntry[] = [];
  const allowed: Record<string, string[]> = {
    balance_reclassification: ["current", "long_term"],
    payment_interest: ["current", "long_term", "interest"],
    depreciation: ["accumulated", "depreciation"],
    new_recognition: ["asset_cost", "current", "long_term"],
    settlement: ["current", "long_term", "interest", "settlement_cash"],
  };
  for (const [id, items] of sets) {
    const treatment = items[0].input.treatment;
    // A balance is not evidence that cash moved, an asset was acquired, or interest was paid.
    if (items.length < 2 || items.some(i => !allowed[treatment]?.includes(i.row.metric))) continue;
    if (["new_recognition", "settlement", "payment_interest"].includes(treatment) && items.some(i => !i.input.explanation.trim())) continue;
    if (treatment === "depreciation" && !items.some(i => i.row.metric === "depreciation")) continue;
    if (treatment === "payment_interest" && !items.some(i => i.row.metric === "interest")) continue;
    if (treatment === "new_recognition" && !items.some(i => i.row.metric === "asset_cost" && i.difference > 0 && i.input.amount === 0)) continue;
    if (treatment === "settlement" && !items.some(i => i.row.metric === "settlement_cash" && i.difference < 0 && i.input.amount === 0)) continue;
    const differences = items.reduce((s, i) => s + i.difference, 0);
    if (Math.abs(rounded(differences)) > 0.001) continue;
    if (new Set(items.map(i => i.input.accountNumber.trim().toLowerCase())).size < 2) continue;
    const lines = items.map(i => ({
      key: i.row.key, account: `${i.input.accountNumber} — ${i.input.accountName}`,
      debit: i.difference > 0 ? i.difference : 0, credit: i.difference < 0 ? -i.difference : 0,
    }));
    // Same mapped account cannot be its own unexplained debit/credit.
    if (new Set(lines.map(l => l.account)).size < 2) continue;
    entries.push({ id, memo: `${items[0].row.population} — ${items[0].row.lender}: ${treatment.replaceAll("_", " ")}`, lines,
      assumptions: [
        "Adjust from the entered engagement balances to the application's supported population only. No invented balancing account.",
        "This is an alternative to overlapping source schedule/FV/amendment entries, not an additional posting of them. Already recorded rows are excluded.",
        ...items.map(i => `${i.input.accountNumber}: source ${i.input.sourceReference}${i.input.explanation ? `; ${i.input.explanation}` : ""}`),
      ],
    });
  }
  return entries;
}
