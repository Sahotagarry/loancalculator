import { describe, expect, it } from "vitest";
import type { Loan } from "@workspace/db";
import { measureFvAssessment } from "./fv-assessment";
import { calculateAmortization, calculateFairValueSchedule } from "@workspace/amortization";

const loan = {
  principal: "100000", downPayment: "10000", interestRate: "1",
  amortizationYears: 5, termYears: 5, startDate: "2024-01-31",
  paymentFrequency: "monthly", rateType: "fixed", ioMonths: 0,
  graceMonths: 0, specificIoMonths: "", balloonPayment: "0",
  paymentTiming: "end", graceTermMode: "included",
} as Loan;

describe("server-confirmed FV measurements", () => {
  it("measures the entered rate using unchanged contractual payments and financed principal", () => {
    const startDate = new Date("2024-01-31T00:00:00Z");
    const contractual = calculateAmortization(90_000, 1, 5, 5, startDate, 0, [], 0, "monthly", null, 0, "capitalized", { paymentTiming: "end" });
    const fv = calculateFairValueSchedule(contractual.schedule, 8, "monthly", { paymentTiming: "end", commencementDate: startDate });
    const snapshot = measureFvAssessment(loan, 8);
    expect(snapshot.difference).toBeCloseTo(90_000 - fv.fairValue, 2);
    expect(snapshot.absoluteDifference).toBe(Math.abs(snapshot.difference));
    expect(snapshot.fairValue).toBeCloseTo(fv.fairValue, 2);
    expect(snapshot.marketRate).toBe(8);
    expect(snapshot.difference).toBeGreaterThan(measureFvAssessment(loan, 6.45).difference);
  });
  it("respects first installment, advance payments and dated principal events", () => {
    const changed = { ...loan, paymentTiming: "beginning", firstPaymentAmount: "5000" };
    const events = [{
      id: "payment-1",
      effectiveDate: new Date("2025-01-31T00:00:00Z"), sequence: 0,
      ordering: "after_scheduled_payment" as const, amount: 2000, treatment: "keep_payment" as const,
    }];
    expect(measureFvAssessment(changed, 8, events).difference).not.toBe(measureFvAssessment(loan, 8).difference);
    expect(changed.firstPaymentAmount).toBe("5000");
  });
  it("requires frozen approved assumptions for prime-linked measurement", () => {
    expect(() => measureFvAssessment({ ...loan, rateType: "prime_linked" }, 8)).toThrow("frozen");
    const approved = { ...loan, rateType: "prime_linked", initialFvRateAssumption: { approved: true, events: [] } };
    expect(measureFvAssessment(approved, 8)).toEqual(measureFvAssessment(loan, 8));
  });
  it.each([0, -1, Infinity, NaN])("rejects invalid rate %s", rate => {
    expect(() => measureFvAssessment(loan, rate)).toThrow("positive");
  });
});
