import { addMonths, differenceInCalendarMonths } from "date-fns";
import { calculateAmortization, type AmortizationResult, type AmortizationRow, type Frequency } from "./index";
import { calculateLeaseSchedule } from "./lease-schedule";
import { leaseAssetAmortizationYears, leaseScheduleSupportIssue, type LeaseEndingTerms } from "./lease-ending";
import { depreciationSchedule, selectedAssetPolicy, type AssetPolicyAdoption } from "./depreciation";

export interface LeaseChange {
  kind: "amendment" | "buyout";
  effectiveDate: string;
  sameDayPayment: "replace" | "after";
  sourceReference: string;
  documentId?: string;
  rationale: string;
  /** Complete remaining contractual payments, excluding tax and services. */
  cashFlows: Array<{ date: string; amount: number; sourceReference: string }>;
  settlementPrincipal: number;
  settlementInterest: number;
  settlementInterestTreatment?: "separate" | "included_in_principal";
  fees: number;
  feeTreatment: "expense" | "asset";
  tax: number;
  taxTreatment: "recoverable" | "nonrecoverable" | "excluded" | "unresolved";
  ownership: "unchanged" | "owned" | "returned";
  remainingAssetLifeMonths?: number;
  otherTerms?: Array<{ term: string; value: string; sourceReference: string }>;
  issues: string[];
  resolvedIssues: string[];
  id?: string;
  confirmedAt?: string;
  confirmedBy?: string;
  revisionId?: string;
  replaceChangeId?: string;
}

export interface LeaseChangeLoan {
  isCapitalLease?: boolean | null;
  principal: string | number;
  downPayment?: string | number | null;
  interestRate: string | number;
  startDate: string;
  termYears: number;
  amortizationYears: number;
  termMonths?: number | null;
  paymentOverride?: string | number | null;
  monthlyPayment?: string | number | null;
  firstPaymentAmount?: string | number | null;
  firstPaymentDate?: string | null;
  semiMonthlyFirstDueDay?: number | null;
  semiMonthlySecondDueDay?: number | null;
  interestMethod?: import("./interest-method").InterestMethod | null;
  activeEvents?: Array<{ id: string; effectiveDate: string; ordering: "before_scheduled_payment" | "after_scheduled_payment"; sequence: number; amount: string | number | null; treatment: "keep_payment" | "keep_maturity" }> | null;
  paymentFrequency?: string | null;
  paymentTiming?: string | null;
  graceMonths?: number | null;
  graceTermMode?: string | null;
  graceInterestTreatment?: string | null;
  ioMonths?: number | null;
  specificIoMonths?: string | null;
  balloonPayment?: string | number | null;
  leaseEndingTerms?: Record<string, unknown> | LeaseEndingTerms | null;
  assetCost?: string | number | null;
  assetUsefulLife?: number | null;
  transferOfOwnership?: boolean | null;
  bargainPurchaseOption?: boolean | null;
  leaseChanges?: LeaseChange[] | null;
  assetPolicyAdoptions?: AssetPolicyAdoption[] | null;
  fiscalYearEnd?: string | null;
}

export const leaseDate = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00`);
const dateKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const money = (n: number) => Math.round(n * 100) / 100;
function validDate(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(leaseDate(s).getTime()) && dateKey(leaseDate(s)) === s;
}
/** Whole anniversaries plus the fraction of the following contractual month. */
function monthsBetween(from: Date, to: Date): number {
  let months = differenceInCalendarMonths(to, from);
  if (addMonths(from, months) > to) months--;
  const anchor = addMonths(from, months);
  // Date-only contracts use civil days, not 23/25-hour daylight-saving days.
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return months + (day(to) - day(anchor)) / (day(addMonths(from, months + 1)) - day(anchor));
}
export function leaseChangeRate(loan: LeaseChangeLoan): number {
  const e = loan.leaseEndingTerms as unknown as LeaseEndingTerms | null;
  return Number(e?.incrementalBorrowingRate != null && e.implicitRate != null
    ? Math.min(e.incrementalBorrowingRate, e.implicitRate)
    : e?.incrementalBorrowingRate ?? e?.implicitRate ?? e?.discountRate ?? loan.interestRate);
}

/** Same capital-lease baseline used by the API preview and all reporting consumers. */
export function capitalLeaseBaseSchedule(loan: LeaseChangeLoan): AmortizationResult {
  if (loan.leaseEndingTerms) {
    const issue = leaseScheduleSupportIssue(loan);
    if (loan.leaseEndingTerms.status !== "reviewed" || issue) throw new Error(issue ?? "Review original lease ending evidence first.");
    return calculateLeaseSchedule({
      monthlyPayment: Number(loan.paymentOverride ?? loan.monthlyPayment),
      firstPaymentAmount: loan.firstPaymentAmount == null ? null : Number(loan.firstPaymentAmount),
      termMonths: loan.termMonths ?? Math.round(loan.termYears * 12),
      paymentAtBeginning: loan.paymentTiming === "beginning",
      downPayment: Number(loan.downPayment ?? 0),
      openingAmount: Number(loan.principal) - Number(loan.downPayment ?? 0),
      annualRate: leaseChangeRate(loan), ending: loan.leaseEndingTerms as unknown as LeaseEndingTerms,
      startDate: leaseDate(loan.startDate),
    });
  }
  return calculateAmortization(
    Number(loan.principal) - Number(loan.downPayment ?? 0), Number(loan.interestRate),
    loan.amortizationYears, loan.termYears, leaseDate(loan.startDate), loan.ioMonths ?? 0,
    loan.specificIoMonths?.split(",").map(Number).filter(Number.isFinite) ?? [],
    Number(loan.balloonPayment ?? 0), (loan.paymentFrequency ?? "monthly") as Frequency,
    loan.paymentOverride == null ? null : Number(loan.paymentOverride), loan.graceMonths ?? 0,
    loan.graceInterestTreatment === "none" ? "none" : "capitalized",
    { paymentTiming: loan.paymentTiming === "beginning" ? "beginning" : "end",
      graceTermMode: loan.graceTermMode === "added" ? "added" : "included",
      firstPaymentDate: loan.firstPaymentDate ? leaseDate(loan.firstPaymentDate) : undefined,
      firstPaymentAmount: loan.firstPaymentAmount == null ? null : Number(loan.firstPaymentAmount),
      interestMethod: loan.interestMethod,
      semiMonthlyDueDays: loan.semiMonthlyFirstDueDay != null && loan.semiMonthlySecondDueDay != null ? [loan.semiMonthlyFirstDueDay, loan.semiMonthlySecondDueDay] : undefined,
      principalEvents: loan.activeEvents?.map(e => ({ ...e, effectiveDate: leaseDate(e.effectiveDate), amount: Number(e.amount) })) },
  );
}

export function validateLeaseChange(change: LeaseChange, loan: LeaseChangeLoan): void {
  if (!["amendment", "buyout"].includes(change.kind)) throw new Error("Select amendment or buyout.");
  if (!validDate(change.effectiveDate) || change.effectiveDate < loan.startDate.slice(0, 10)) throw new Error("Enter a valid effective date on or after commencement.");
  if (!["replace", "after"].includes(change.sameDayPayment)) throw new Error("Review same-day payment ownership.");
  if (!change.sourceReference?.trim() || !change.rationale?.trim()) throw new Error("Source reference and accounting rationale are required.");
  if (change.otherTerms?.some(t => !t.term.trim() || !t.value.trim() || !t.sourceReference.trim())) throw new Error("Each other revised term needs its new value and source reference.");
  if (!Number.isFinite(leaseChangeRate(loan)) || leaseChangeRate(loan) < 0) throw new Error("Original lease discount rate is invalid.");
  for (const value of [change.settlementPrincipal, change.settlementInterest, change.fees, change.tax]) {
    if (!Number.isFinite(value) || value < 0) throw new Error("Settlement amounts, fees and tax must be finite and nonnegative.");
  }
  if (!["expense", "asset"].includes(change.feeTreatment) || !["recoverable", "nonrecoverable", "excluded"].includes(change.taxTreatment)) throw new Error("Resolve fee and tax treatment.");
  if (change.taxTreatment === "excluded" && change.tax !== 0) throw new Error("Excluded tax must be zero.");
  if (change.issues.some(issue => !change.resolvedIssues.includes(issue))) throw new Error("Resolve every material document issue before confirmation.");
  if (change.kind === "amendment") {
    if (change.ownership !== "unchanged") throw new Error("Use Record Buyout for an ownership settlement.");
    if (change.settlementPrincipal || change.settlementInterest || change.fees || change.tax) throw new Error("Amendment fees or settlements require separate settlement evidence; do not mix them into rentals.");
    if (!change.cashFlows.length || change.cashFlows.length > 1200) throw new Error("Enter the complete remaining payment stream (maximum 1,200 payments).");
    let prior = "";
    for (const flow of change.cashFlows) {
      if (!validDate(flow.date) || flow.date < change.effectiveDate || (change.sameDayPayment === "after" && flow.date === change.effectiveDate)
        || flow.date <= prior || !Number.isFinite(flow.amount) || flow.amount < 0 || !flow.sourceReference.trim()) {
        throw new Error("Remaining payments need unique ascending dates, nonnegative amounts and source references, after the effective time.");
      }
      prior = flow.date;
    }
  } else {
    if (!["owned", "returned"].includes(change.ownership)) throw new Error("Confirm whether the asset is owned or returned.");
    if (change.cashFlows.length) throw new Error("A final settlement cannot also retain future lease payments.");
    if (!["separate", "included_in_principal"].includes(change.settlementInterestTreatment ?? "")) throw new Error("Confirm whether accrued interest is paid separately or included in the settlement principal.");
    if (change.settlementInterestTreatment === "included_in_principal" && change.settlementInterest > 0) throw new Error("Interest included in principal cannot also be entered as separately paid interest.");
    if (change.ownership === "returned" && change.feeTreatment === "asset" && change.fees) throw new Error("Returned assets cannot capitalize settlement fees.");
  }
  if (change.remainingAssetLifeMonths != null && (!Number.isInteger(change.remainingAssetLifeMonths) || change.remainingAssetLifeMonths < 1 || change.remainingAssetLifeMonths > 1200)) throw new Error("Remaining asset life must be 1–1,200 whole months.");
  if (change.kind === "buyout" && change.ownership === "owned" && !change.remainingAssetLifeMonths) throw new Error("Enter the remaining useful life of the acquired asset.");
}

export interface LeaseChangeImpact {
  change: LeaseChange;
  liabilityBefore: number;
  liabilityAfter: number;
  accruedInterest: number;
  assetAdjustment: number;
  gainLoss: number;
  cash: number;
  principalPaid: number;
  interestPaid: number;
  assetBefore?: number;
  assetAfter?: number;
  proposedTreatment: string;
  lines: Array<{ account: string; debit: number; credit: number }>;
}
export type LeaseChangeRow = AmortizationRow & { liabilityAdjustment?: number; leaseChangeId?: string };

export interface LeaseAssetYear {
  fiscalYear: number;
  openingNbv: number;
  depreciation: number;
  accumulated: number;
  closingNbv: number;
  additions: number;
  disposals: number;
}

/**
 * Event entries use the policy applicable at the event date, not a later
 * reporting reassessment. Reporting rows may use that reassessment (whose
 * effect is shown separately by asset support), but must not mutate entries.
 */
export function leaseChangedAssetSchedule(loan: LeaseChangeLoan, impacts: LeaseChangeImpact[], fyMonth: number, fyDay: number): LeaseAssetYear[] {
  for (const [index, impact] of impacts.entries()) {
    if (impact.assetBefore != null) continue;
    const historical = impacts.slice(0, index + 1).map(i => ({ ...i, lines: [...i.lines] }));
    leaseAssetScheduleOnBasis(loan, historical, fyMonth, fyDay,
      selectedAssetPolicy(loan.assetPolicyAdoptions, impact.change.effectiveDate));
    Object.assign(impact, historical[index]);
  }
  const policy = selectedAssetPolicy(loan.assetPolicyAdoptions, loan.fiscalYearEnd ?? "9999-12-31");
  return leaseAssetScheduleOnBasis(loan, impacts.map(i => ({ ...i, lines: [...i.lines] })), fyMonth, fyDay, policy);
}

/** Month-based depreciation retains the application's original acquisition-month convention. */
function leaseAssetScheduleOnBasis(
  loan: LeaseChangeLoan, impacts: LeaseChangeImpact[], fyMonth: number, fyDay: number, policy: AssetPolicyAdoption | null,
): LeaseAssetYear[] {
  const cost = policy?.cost ?? Number(loan.assetCost ?? 0);
  const salvage = policy?.salvage ?? 0;
  let nbv = cost, accumulated = 0;
  let life = policy?.method === "declining_balance" ? 2400 : Math.round((policy?.usefulLifeYears ?? leaseAssetAmortizationYears(loan)) * 12);
  if (!(nbv > 0) || !(life > 0)) {
    if (impacts.length) throw new Error("Enter the original leased asset cost and supported depreciation life before processing changes.");
    return [];
  }
  let monthly = policy?.method === "declining_balance" ? nbv * policy.decliningRate! / 1200 : (nbv - salvage) / life;
  const start = leaseDate(policy?.inServiceDate ?? loan.startDate);
  const firstPolicyRow = policy ? depreciationSchedule(cost, policy.inServiceDate, policy, fyMonth, fyDay)[0] : null;
  const firstYearMonths = firstPolicyRow ? Math.min(12, (firstPolicyRow.fiscalYear - start.getFullYear()) * 12 + fyMonth - start.getMonth() + 1) : 12;
  let lastFy: number | null = null;
  const years = new Map<number, LeaseAssetYear>();
  let eventIndex = 0;
  for (let m = 0; m < 2400; m++) {
    const date = addMonths(new Date(start.getFullYear(), start.getMonth(), 1), m);
    const next = addMonths(date, 1);
    const fiscalEnd = new Date(date.getFullYear(), fyMonth, Math.min(fyDay, new Date(date.getFullYear(), fyMonth + 1, 0).getDate()));
    const fy = date > fiscalEnd ? date.getFullYear() + 1 : date.getFullYear();
    if (policy && fy !== lastFy) {
      if (policy.method === "declining_balance") monthly = nbv * policy.decliningRate! / 1200;
      else if (eventIndex === 0) monthly = (cost - salvage) / (policy.usefulLifeYears! * 12);
      if (fy === firstPolicyRow?.fiscalYear && eventIndex === 0) monthly = firstPolicyRow.depreciation / firstYearMonths;
    }
    lastFy = fy;
    const year = years.get(fy) ?? { fiscalYear: fy, openingNbv: nbv, depreciation: 0, accumulated, closingNbv: nbv, additions: 0, disposals: 0 };
    while (eventIndex < impacts.length && leaseDate(impacts[eventIndex].change.effectiveDate) < next) {
      const impact = impacts[eventIndex++];
      const c = impact.change;
      const addJournal = impact.assetBefore == null;
      impact.assetBefore = nbv;
      if (c.kind === "buyout" && c.ownership === "returned") {
        year.disposals += nbv;
        if (addJournal) impact.lines.push({ account: "Loss on leased asset disposal", debit: money(nbv), credit: 0 },
          { account: "Accumulated depreciation — leased asset", debit: money(accumulated), credit: 0 },
          { account: "Leased asset", debit: 0, credit: money(nbv + accumulated) });
        if (addJournal) impact.gainLoss += nbv;
        nbv = 0; life = 0; accumulated = 0;
      } else {
        if (nbv + impact.assetAdjustment < -0.005) throw new Error("The amendment would reduce the leased asset below zero. Obtain a supported alternative accounting assessment.");
        nbv = Math.max(0, nbv + impact.assetAdjustment);
        year.additions += impact.assetAdjustment;
        if (c.kind === "buyout" && addJournal) {
          impact.lines.push({ account: "Owned asset", debit: money(nbv - impact.assetAdjustment + accumulated), credit: 0 },
            { account: "Leased asset", debit: 0, credit: money(nbv - impact.assetAdjustment + accumulated) });
          if (accumulated) impact.lines.push(
            { account: "Accumulated depreciation — leased asset", debit: money(accumulated), credit: 0 },
            { account: "Accumulated depreciation — owned asset", debit: 0, credit: money(accumulated) },
          );
        }
        const includesLastMonth = loan.paymentTiming === "beginning" || (c.cashFlows[0]?.date ?? "") === c.effectiveDate;
        life = c.remainingAssetLifeMonths ?? (loan.transferOfOwnership || loan.bargainPurchaseOption
          ? Math.max(1, life) : Math.max(1, differenceInCalendarMonths(leaseDate(c.cashFlows.at(-1)?.date ?? c.effectiveDate), date) + (includesLastMonth ? 1 : 0)));
        monthly = policy?.method === "declining_balance" ? nbv * policy.decliningRate! / 1200 : Math.max(0, nbv - salvage) / life;
      }
      impact.assetAfter = nbv;
    }
    const depreciation = Math.max(0, Math.min(nbv - salvage, monthly));
    nbv -= depreciation; accumulated += depreciation; life = Math.max(0, life - 1);
    year.depreciation += depreciation; year.accumulated = accumulated; year.closingNbv = nbv;
    years.set(fy, year);
    if (nbv - salvage < 0.005 && eventIndex >= impacts.length) break;
  }
  return [...years.values()];
}

/** Historical rows are never edited. The chosen phase owns a same-day rental once. */
export function applyLeaseChanges(loan: LeaseChangeLoan, baseline: AmortizationResult, changes = loan.leaseChanges ?? []): AmortizationResult & { leaseChangeImpacts: LeaseChangeImpact[] } {
  let schedule: LeaseChangeRow[] = [...baseline.schedule];
  const impacts: LeaseChangeImpact[] = [];
  let lastEffective = "", settled = false;
  const rate = Number(baseline.evidenceMetadata?.effectiveAnnualRate ?? leaseChangeRate(loan)) / 1200;
  for (const change of changes) {
    if (settled || change.effectiveDate <= lastEffective) throw new Error("Changes must be chronological and cannot follow a final buyout.");
    validateLeaseChange(change, loan);
    const effective = leaseDate(change.effectiveDate);
    // Settlement accrual is not a rental or evidence of an actual payment.
    const history = schedule.filter(row => row.date < effective || (row.date.getTime() === effective.getTime() && change.sameDayPayment === "after" && row.rowType !== "accrued_interest_settlement"));
    const last = history.at(-1);
    const previousBalance = last?.balance ?? Number(loan.principal) - Number(loan.downPayment ?? 0);
    // Keep each amended phase on the same date axis as its discounted rentals.
    // Re-anchoring the fraction at every payment is not additive at month end.
    const priorDate = last?.date ?? leaseDate(loan.startDate);
    const priorAnchor = lastEffective ? leaseDate(lastEffective) : priorDate;
    const accruedMonths = monthsBetween(priorAnchor, effective) - monthsBetween(priorAnchor, priorDate);
    const accruedInterest = previousBalance * ((1 + rate) ** accruedMonths - 1);
    const capitalizeAccrual = change.kind === "amendment" || change.settlementInterestTreatment === "included_in_principal";
    const liabilityBefore = previousBalance + (capitalizeAccrual ? accruedInterest : 0);
    const after = change.kind === "amendment"
      ? change.cashFlows.reduce((sum, f) => sum + f.amount / ((1 + rate) ** monthsBetween(effective, leaseDate(f.date))), 0) : 0;
    const assetAdjustment = change.kind === "amendment" ? after - liabilityBefore
      : (change.feeTreatment === "asset" ? change.fees : 0) + (change.ownership === "owned" && change.taxTreatment === "nonrecoverable" ? change.tax : 0);
    const gainLoss = change.kind === "buyout" ? change.settlementPrincipal - liabilityBefore : 0;
    // An all-in settlement pays accrued interest first; it does not turn that
    // interest into principal cash. Any waived accrual remains noncash expense.
    const includedInterestPaid = change.kind === "buyout" && capitalizeAccrual
      ? Math.min(change.settlementPrincipal, accruedInterest) : 0;
    const principalPaid = change.kind === "buyout" ? change.settlementPrincipal - includedInterestPaid : 0;
    const interestPaid = change.kind === "buyout" ? change.settlementInterest + includedInterestPaid : 0;
    const lines: LeaseChangeImpact["lines"] = [];
    const signed = (account: string, amount: number) => { if (Math.abs(amount) > 0.000001) lines.push({ account, debit: money(Math.max(0, amount)), credit: money(Math.max(0, -amount)) }); };
    // Accrued contractual interest increases the liability before remeasurement/settlement.
    if (capitalizeAccrual) {
      signed("Interest expense", accruedInterest);
      signed("Capital lease obligation", -accruedInterest);
    }
    if (change.kind === "amendment") {
      signed("Leased asset", assetAdjustment); signed("Capital lease obligation", -assetAdjustment);
    } else {
      signed("Capital lease obligation", liabilityBefore);
      signed("Settlement loss / (gain)", gainLoss);
      signed("Interest expense — settlement", change.settlementInterest);
      signed(change.feeTreatment === "asset" ? "Owned asset" : "Settlement fees expense", change.fees);
      signed(change.taxTreatment === "recoverable" ? "Recoverable tax" : change.ownership === "owned" ? "Owned asset" : "Nonrecoverable tax expense", change.tax);
      signed("Cash", -(change.settlementPrincipal + change.settlementInterest + change.fees + change.tax));
    }
    const impact: LeaseChangeImpact = { change, liabilityBefore, liabilityAfter: after, accruedInterest, assetAdjustment, gainLoss, principalPaid, interestPaid,
      cash: change.settlementPrincipal + change.settlementInterest + change.fees + change.tax,
      proposedTreatment: change.kind === "amendment"
        ? "ASPE 3065 continuing capital lease: remeasure remaining documented minimum payments at the existing discount rate; adjust the leased asset prospectively. No termination or replacement is assumed."
        : "Actual final settlement: derecognize the obligation; show settlement gain/loss, interest, fees and tax separately. Retain and reclassify the asset only when ownership is acquired; otherwise derecognize it.",
      lines };
    impacts.push(impact);
    // Noncash change is separate from principal cash, so cash-flow disclosures do not count a write-off as repayment.
    const adjustment = change.kind === "amendment" ? after - previousBalance : principalPaid - previousBalance;
    const transitionRow: LeaseChangeRow = {
      month: history.length + 1, date: effective, payment: 0, principal: 0,
      // Paid accrual is recognized on the same-date cash row exactly once.
      interest: capitalizeAccrual ? accruedInterest - includedInterestPaid : 0,
      totalInterest: 0, balance: previousBalance + adjustment, openingBalance: previousBalance,
      isInterestOnly: false, rowType: "lease_change", liabilityAdjustment: adjustment, leaseChangeId: change.id,
    };
    schedule = [...history, transitionRow];
    let balance = after, previous = effective;
    if (change.kind === "buyout") {
      schedule.push({ month: schedule.length + 1, date: effective, openingBalance: principalPaid,
        payment: change.settlementPrincipal + change.settlementInterest, principal: principalPaid,
        interest: interestPaid, totalInterest: 0, balance: 0, isInterestOnly: false, rowType: "lease_buyout", leaseChangeId: change.id });
      settled = true;
    } else {
      for (const flow of change.cashFlows) {
        const date = leaseDate(flow.date);
        const elapsedMonths = monthsBetween(effective, date) - monthsBetween(effective, previous);
        const interest = balance * ((1 + rate) ** elapsedMonths - 1);
        const principal = flow.amount - interest;
        schedule.push({ month: schedule.length + 1, date, payment: flow.amount, principal, interest, openingBalance: balance,
          totalInterest: 0, balance: Math.abs(balance - principal) < 0.005 ? 0 : balance - principal, isInterestOnly: false });
        balance -= principal; previous = date;
      }
    }
    lastEffective = change.effectiveDate;
  }
  let totalInterest = 0;
  if (impacts.length) {
    const reportingEnd = loan.fiscalYearEnd ? leaseDate(loan.fiscalYearEnd) : new Date(2000, 11, 31);
    if (!Number.isFinite(reportingEnd.getTime())) throw new Error("Enter a valid reporting fiscal year end before processing lease changes.");
    leaseChangedAssetSchedule(loan, impacts, reportingEnd.getMonth(), reportingEnd.getDate());
    for (const impact of impacts) {
      const diff = money(impact.lines.reduce((sum, l) => sum + l.debit - l.credit, 0));
      if (diff) {
        // Component rounding must not leave an unbalanced proposed entry.
        impact.lines.push({ account: "Rounding", debit: Math.max(0, -diff), credit: Math.max(0, diff) });
      }
    }
  }
  if (changes.length) schedule = schedule.map((row, i) => ({ ...row, month: i + 1, totalInterest: totalInterest += row.interest }));
  return { ...baseline, schedule, leaseChangeImpacts: impacts,
    totalInterest: changes.length ? totalInterest : baseline.totalInterest,
    totalPayment: changes.length ? schedule.reduce((sum, r) => sum + r.payment, 0) : baseline.totalPayment,
    monthlyPayment: changes.length ? changes.at(-1)!.cashFlows.find(f => f.amount > 0)?.amount ?? 0 : baseline.monthlyPayment,
    evidenceMetadata: { ...baseline.evidenceMetadata, ...(changes.length ? { leaseChangeImpacts: impacts } : {}) } };
}
