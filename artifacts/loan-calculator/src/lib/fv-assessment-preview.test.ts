import { describe, expect, it } from "vitest";
import { previewFvAssessment } from "./fv-assessment-preview";
import { calculateBookedSchedule } from "./aspe-utils";
import { confirmedFvMeasurement } from "./fv-assessment-evidence";

const loan = {
  principal: 100_000, downPayment: 10_000, interestRate: 1,
  amortizationYears: 5, termYears: 5, startDate: "2024-01-31",
  paymentFrequency: "monthly", fvDecision: "trivial", fvRate: null,
};

describe("draft fair-value measurement", () => {
  it("recalculates at the typed rate, preserving contractual cash and the saved decision", () => {
    const saved = JSON.stringify(loan);
    const before = calculateBookedSchedule(loan);
    const low = previewFvAssessment(loan, "6.45", { trivialThreshold: 100, materiality: 5000 })!;
    const high = previewFvAssessment(loan, "8", { trivialThreshold: 100, materiality: 5000 })!;
    expect(high.difference).toBeGreaterThan(low.difference);
    expect(high.financedAmount).toBe(90_000);
    const alternative = calculateBookedSchedule({ ...loan, fvDecision: "use_fv", fvRate: 8 });
    expect(high.difference).toBeCloseTo(90_000 - alternative.fairValue!, 2);
    expect(alternative.schedule.map(x => x.payment)).toEqual(before.schedule.map(x => x.payment));
    expect(JSON.stringify(loan)).toBe(saved);
    expect(calculateBookedSchedule(loan)).toEqual(before);
  });
  it.each(["", " ", "0", "-1", "NaN", "Infinity", "abc"])("clears invalid input %j instead of showing an old amount", value => {
    expect(previewFvAssessment(loan, value, {})).toBeNull();
  });
  it("uses the same freshly calculated difference for threshold comparisons and reset", () => {
    const original = previewFvAssessment(loan, "6.45", {})!;
    expect(previewFvAssessment(loan, "6.45", { trivialThreshold: original.difference + 1 })!.suggestedTreatment).toBe("trivial");
    expect(previewFvAssessment(loan, "6.45", { trivialThreshold: 1, materiality: original.difference + 1 })!.suggestedTreatment).toBe("immaterial");
    expect(previewFvAssessment(loan, "8", { trivialThreshold: 1, materiality: 2 })!.suggestedTreatment).toBe("use_fv");
    expect(previewFvAssessment(loan, "6.45", {})!.difference).toBe(original.difference);
  });
});

describe("confirmed assessment evidence", () => {
  it("does not reconstruct missing historical amounts", () => {
    expect(confirmedFvMeasurement({ marketEffectiveRate: 6.45 })).toBeNull();
  });
  it("accepts signed premiums but rejects inconsistent or nonfinite measurements", () => {
    const assessment = {
      marketRate: 3, financedAmount: 100, fairValue: 110, difference: -10,
      absoluteDifference: 10, basis: "day_one_fixed_contractual_cash_flows",
    };
    expect(confirmedFvMeasurement({ assessment })).toEqual(assessment);
    expect(confirmedFvMeasurement({ assessment: { ...assessment, difference: 5 } })).toBeNull();
    expect(confirmedFvMeasurement({ assessment: { ...assessment, marketRate: Infinity } })).toBeNull();
  });
});
