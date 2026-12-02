import { suggestFvDecision } from "@workspace/amortization";
import { calculateBookedSchedule, type BookedScheduleInput } from "./aspe-utils";
import { parseFvRateInput } from "./fv-rate";

/** Draft-only calculation: never mutates the loan or its confirmed treatment. */
export function previewFvAssessment(
  loan: BookedScheduleInput,
  rateText: string,
  thresholds: { trivialThreshold?: string | number | null; materiality?: string | number | null },
) {
  const marketRate = parseFvRateInput(rateText);
  if (marketRate == null) return null;
  const result = calculateBookedSchedule({ ...loan, fvDecision: "use_fv", fvRate: marketRate });
  if (result.fairValue == null || !Number.isFinite(result.fairValue)) return null;
  const financedAmount = Number(loan.principal) - Number(loan.downPayment ?? 0);
  const difference = Number((financedAmount - result.fairValue).toFixed(2));
  const threshold = (value: string | number | null | undefined) => {
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
  };
  return {
    marketRate,
    financedAmount,
    fairValue: result.fairValue,
    difference,
    suggestedTreatment: suggestFvDecision(
      difference, threshold(thresholds.trivialThreshold), threshold(thresholds.materiality),
    ),
  };
}
