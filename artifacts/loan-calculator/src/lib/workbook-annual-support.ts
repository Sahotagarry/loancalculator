import { format, isValid, parseISO, subYears } from "date-fns";
import { buildLoanSummary, calculateBookedSchedule, hydrateLinkedAgreementPredecessors } from "./aspe-utils";
import { assetSupport } from "./asset-support";
import { getFiscalYear, getFyEndParts } from "./fiscal";
import { buildFileWorkpapers, excelNumbers, type FileWorkpaperInput, type Workpaper, type WorkpaperLoanInput } from "./workpaper-export";

export type AnnualAmounts = { nbv: number | null; principal: number | null; interest: number | null; total: number };
export type AnnualWorkbookRow = {
  loan: WorkpaperLoanInput;
  workpaper: Workpaper;
  current: AnnualAmounts | null;
  prior: AnnualAmounts | null;
  priorOnly: boolean;
  basis: string;
  priorLoan: WorkpaperLoanInput | null;
  priorEnd: string;
};

export function prepareWorkbookInput(input: FileWorkpaperInput): FileWorkpaperInput {
  const prepare = (loans: WorkpaperLoanInput[]) => {
    const byId = new Map(loans.map(loan => [loan.id, loan]));
    for (const loan of loans) {
      const seen = new Set<string>();
      let node: WorkpaperLoanInput | undefined = loan;
      while (node) {
        if (seen.has(node.id)) throw new Error(`${loan.name}: agreement lineage contains a cycle.`);
        seen.add(node.id);
        if (!node.predecessorAgreementId) break;
        const predecessor = byId.get(node.predecessorAgreementId);
        if (!predecessor) throw new Error(`${loan.name}: required predecessor agreement is unavailable.`);
        node = predecessor;
      }
    }
    return hydrateLinkedAgreementPredecessors(loans, loans);
  };
  return { ...input, loans: prepare(input.loans), priorYear: input.priorYear
    ? { ...input.priorYear, loans: prepare(input.priorYear.loans) } : undefined };
}

/** Same asset policy and depreciation engine used by the asset-detail screen. */
export function workpaperAssetNbv(loan: WorkpaperLoanInput, yearEnd: string): number | null {
  return assetSupport(loan, yearEnd).reportingNbv;
}

export function annualAmounts(loan: WorkpaperLoanInput, yearEnd: string): AnnualAmounts {
  const end = parseISO(yearEnd), start = subYears(end, 1);
  if (!isValid(end)) throw new Error("A valid fiscal year end is required for Annual Summary.");
  loan = { ...loan, leaseChanges: loan.leaseChanges?.filter(change => change.effectiveDate <= yearEnd) };
  const summary = buildLoanSummary(loan, end, yearEnd);
  if (!summary) throw new Error(`${loan.name}: annual accounting support is unavailable.`);
  const nbv = workpaperAssetNbv(loan, yearEnd);
  if ("monthlyStraightLineExpense" in summary) {
    const { month, day } = getFyEndParts(yearEnd), fy = getFiscalYear(end, month, day);
    return { nbv: null, principal: null, interest: null, total: summary.yearlyCash.find(row => row.fiscalYear === fy)?.amount ?? 0 };
  }
  const schedule = calculateBookedSchedule({ ...loan, startDate: loan.startDate! }).schedule;
  let principal = 0, interest = 0;
  for (const row of schedule) {
    if (row.date <= start || row.date > end || row.payment <= 0 || row.isGrace) continue;
    // Count paid amounts only, not unpaid accrual or a balloon. Buyout rows
    // already separate interest included in an all-in settlement from principal.
    const paidPrincipal = Math.max(0, Math.min(row.payment, row.principal));
    principal += paidPrincipal;
    interest += row.payment - paidPrincipal;
  }
  return { nbv, principal, interest, total: principal + interest };
}

/** Link by immutable record lineage, never by lender, name or agreement number. */
export function buildAnnualWorkbookRows(input: FileWorkpaperInput, current: Workpaper[]): AnnualWorkbookRow[] {
  if (input.priorYearRequired && !input.priorYear) throw new Error("Prior Year-End File evidence is still loading or unavailable. Resolve it before exporting.");
  const prior = input.priorYear;
  if (prior && (!isValid(parseISO(prior.fiscalYearEnd)) || prior.fiscalYearEnd >= input.fiscalYearEnd))
    throw new Error("The comparative Year-End File must precede the current reporting date.");
  const priorEnd = prior?.fiscalYearEnd ?? format(subYears(parseISO(input.fiscalYearEnd), 1), "yyyy-MM-dd");
  const currentById = new Map(input.loans.map(loan => [loan.id, loan]));
  const priorById = new Map((prior?.loans ?? []).map(loan => [loan.id, loan]));
  const priorWorkpapers = prior ? buildFileWorkpapers({ ...input, loans: prior.loans, fiscalYearEnd: prior.fiscalYearEnd, priorYear: undefined }, excelNumbers) : [];
  // A suppressed predecessor belongs to its confirmed reporting successor.
  const priorOwner = new Map<string, string>();
  for (const wp of priorWorkpapers) {
    let loan = priorById.get(wp.loanId!);
    const seen = new Set<string>();
    while (loan) {
      if (seen.has(loan.id)) throw new Error("Comparative agreement lineage contains a cycle.");
      seen.add(loan.id);
      if (priorOwner.has(loan.id) && priorOwner.get(loan.id) !== wp.loanId) throw new Error("Comparative predecessor has multiple reporting successors.");
      priorOwner.set(loan.id, wp.loanId!);
      loan = loan.modificationAssessment?.status === "confirmed" && loan.predecessorAgreementId
        ? priorById.get(loan.predecessorAgreementId) : undefined;
    }
  }
  const used = new Set<string>();
  const rows: AnnualWorkbookRow[] = current.map(workpaper => {
    const loan = currentById.get(workpaper.loanId!)!;
    const candidates = new Set<string>(), seen = new Set<string>();
    let node: WorkpaperLoanInput | undefined = loan;
    while (node) {
      if (seen.has(node.id)) throw new Error("Current agreement lineage contains a cycle.");
      seen.add(node.id);
      for (const id of [node.id, node.rolledFromId, node.predecessorAgreementId]) {
        const owner = id && priorOwner.get(id);
        if (owner) candidates.add(owner);
      }
      node = node.modificationAssessment?.status === "confirmed" && node.predecessorAgreementId
        ? currentById.get(node.predecessorAgreementId) : undefined;
    }
    if (candidates.size > 1) throw new Error(`${loan.name}: ambiguous comparative agreement lineage.`);
    const priorId = [...candidates][0];
    if (priorId && used.has(priorId)) throw new Error(`${loan.name}: comparative agreement is linked to multiple current records.`);
    if (priorId) used.add(priorId);
    const previous = priorId ? priorById.get(priorId)! : null;
    return { loan, workpaper, current: annualAmounts(loan, input.fiscalYearEnd),
      prior: previous ? annualAmounts(previous, priorEnd)
        : !prior ? annualAmounts(loan, priorEnd)
          : loan.startDate && loan.startDate > priorEnd ? annualAmounts(loan, priorEnd) : null,
      priorOnly: false, priorLoan: previous ?? (!prior ? loan : null), priorEnd,
      basis: previous ? "Linked prior Year-End File"
        : !prior ? "Prior year reconstructed from current saved terms; no linked prior Year-End File"
          : "No matching prior-file record; pre-commencement amounts are zero, otherwise unavailable" };
  });
  for (const workpaper of priorWorkpapers) {
    if (used.has(workpaper.loanId!)) continue;
    const loan = priorById.get(workpaper.loanId!)!;
    rows.push({ loan, workpaper, current: null, prior: annualAmounts(loan, priorEnd), priorOnly: true, priorLoan: loan, priorEnd,
      basis: "Prior-file-only agreement; current-year amounts unavailable, not assumed zero" });
  }
  return rows;
}
