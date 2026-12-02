import { computeFvAdjustment, type PrincipalPaymentEvent, type RateResetEvent } from "@workspace/amortization";
import type { Loan } from "@workspace/db";

const date = (value: string) => new Date(`${value.split("T")[0]}T00:00:00Z`);

/** Server-owned, immutable measurement of the difference actually assessed. */
export function measureFvAssessment(
  loan: Loan,
  marketRate: number,
  principalEvents: PrincipalPaymentEvent[] = [],
) {
  if (!Number.isFinite(marketRate) || marketRate <= 0) {
    throw new Error("A finite positive market rate is required");
  }
  const assumption = loan.initialFvRateAssumption;
  if (loan.rateType === "prime_linked" && assumption?.approved !== true) {
    throw new Error("Approve the frozen day-one rate assumption before measuring fair value");
  }
  const rawEvents = assumption && loan.rateType === "prime_linked"
    ? (Array.isArray(assumption.events) ? assumption.events : Array.isArray(assumption.rateResetEvents) ? assumption.rateResetEvents : [])
    : [];
  const frozenEvents: RateResetEvent[] = rawEvents.map((raw, index) => {
    const event = raw as Record<string, any>;
    const benchmarkRate = Number(event.benchmarkRate);
    const spread = Number(event.spread);
    return {
      id: event.id, effectiveDate: date(event.effectiveDate),
      ordering: event.ordering === "after_scheduled_payment" ? "after_scheduled_payment" : "before_scheduled_payment",
      sequence: Number.isSafeInteger(event.sequence) ? event.sequence : index,
      benchmarkRate, spread,
      resultingContractualRate: Number(event.resultingContractualRate ?? event.resultingRate ?? benchmarkRate + spread),
      treatment: event.treatment === "keep_maturity" || loan.ratePaymentTreatment === "keep_maturity" ? "keep_maturity" : "keep_payment",
      sourceEvidence: { source: event.sourceSeries ?? event.source ?? event.benchmark ?? "documented rate evidence" },
    };
  });
  const financedAmount = Number(loan.principal) - Number(loan.downPayment ?? 0);
  const startDate = date(loan.startDate);
  const difference = computeFvAdjustment({
    principal: financedAmount, contractualRate: Number(loan.interestRate), fvRate: marketRate,
    amortizationYears: loan.amortizationYears, termYears: loan.termYears, startDate,
    ioMonths: loan.ioMonths ?? 0,
    specificIoMonths: loan.specificIoMonths
      ? loan.specificIoMonths.split(",").map(Number).filter(Number.isFinite) : [],
    balloonPayment: Number(loan.balloonPayment ?? 0),
    frequency: loan.paymentFrequency as "monthly" | "semi-monthly" | "bi-weekly" | "weekly",
    paymentOverride: loan.paymentOverride != null ? Number(loan.paymentOverride) : null,
    graceMonths: loan.graceMonths ?? 0,
    graceInterestTreatment: loan.graceInterestTreatment === "none" ? "none" : "capitalized",
    paymentTiming: loan.paymentTiming === "beginning" ? "beginning" : "end",
    graceTermMode: loan.graceTermMode === "added" ? "added" : "included",
    firstPaymentDate: loan.firstPaymentDate ? date(loan.firstPaymentDate) : undefined,
    semiMonthlyDueDays: loan.semiMonthlyFirstDueDay != null && loan.semiMonthlySecondDueDay != null
      ? [loan.semiMonthlyFirstDueDay, loan.semiMonthlySecondDueDay] : undefined,
  }, {
    interestMethod: loan.interestMethod,
    commencementDate: startDate,
    firstPaymentAmount: loan.firstPaymentAmount != null ? Number(loan.firstPaymentAmount) : null,
    principalEvents, fvExpectedRateResetEvents: frozenEvents,
  });
  if (difference == null || !Number.isFinite(difference)) {
    throw new Error("The FV assessment difference could not be calculated");
  }
  return {
    marketRate, financedAmount,
    fairValue: Number((financedAmount - difference).toFixed(2)),
    difference, absoluteDifference: Math.abs(difference),
    basis: "day_one_fixed_contractual_cash_flows" as const,
  };
}
