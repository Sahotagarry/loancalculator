import { describe, expect, it } from "vitest";
import { applyLeaseChanges, capitalLeaseBaseSchedule, leaseDate, type LeaseChange, type LeaseChangeLoan } from "./lease-changes";

const dates = ["2024-03-31", "2024-04-30", "2024-05-31", "2024-06-30", "2024-07-31",
  "2024-08-31", "2024-09-30", "2024-10-31", "2024-11-30", "2024-12-31",
  "2025-01-31", "2025-02-28", "2025-03-31"];
// Independently specified contractual-month exponents from February 15.
const exponents = [1 + 16 / 31, 2 + 15 / 30, 3 + 16 / 31, 4 + 15 / 30,
  5 + 16 / 31, 6 + 16 / 31, 7 + 15 / 30, 8 + 16 / 31, 9 + 15 / 30,
  10 + 16 / 31, 11 + 16 / 31, 12 + 13 / 28, 13 + 16 / 31];
const loan: LeaseChangeLoan = { isCapitalLease: true, principal: 36000, interestRate: 6,
  amortizationYears: 3, termYears: 3, startDate: "2024-01-31", paymentFrequency: "monthly",
  paymentOverride: 1000, firstPaymentDate: "2024-02-29", assetCost: 36000, assetUsefulLife: 5, fiscalYearEnd: "2025-03-31" };
const amendment: LeaseChange = { id: "february-amendment", kind: "amendment",
  effectiveDate: "2024-02-15", sameDayPayment: "replace", sourceReference: "Executed payment schedule",
  rationale: "All remaining rentals replaced.", cashFlows: [], settlementPrincipal: 0,
  settlementInterest: 0, fees: 0, feeTreatment: "expense", tax: 0, taxTreatment: "excluded",
  ownership: "unchanged", remainingAssetLifeMonths: 36, issues: [], resolvedIssues: [],
  confirmedAt: "2024-02-15", confirmedBy: "Reviewer" };

describe("complete amended payment streams", () => {
  it.each([1100, 110000])("fully extinguishes a February amendment with %s month-end rentals", (payment) => {
    const change = { ...amendment, cashFlows: dates.map(date => ({ date, amount: payment, sourceReference: "Schedule" })) };
    const result = applyLeaseChanges(loan, capitalLeaseBaseSchedule(loan), [change]);
    const pv = exponents.reduce((sum, months) => sum + payment / 1.005 ** months, 0);
    expect(result.leaseChangeImpacts[0].liabilityAfter).toBeCloseTo(pv, 8);
    const rentals = result.schedule.filter(row => row.date >= leaseDate(change.effectiveDate) && row.payment > 0);
    expect(rentals).toHaveLength(dates.length);
    let balance = pv;
    rentals.forEach((row, i) => {
      const interest = balance * (1.005 ** (exponents[i] - (exponents[i - 1] ?? 0)) - 1);
      balance += interest - payment;
      expect(row.date).toEqual(leaseDate(dates[i]));
      expect(row.payment).toBe(payment);
      expect(row.interest).toBeCloseTo(interest, 7);
      expect(row.balance).toBeCloseTo(balance, 7);
    });
    expect(balance).toBeCloseTo(0, 7);
    expect(result.schedule.at(-1)!.balance).toBe(0);
    expect(rentals.reduce((sum, row) => sum + row.principal, 0)).toBeCloseTo(pv, 7);
  });

  it.each(["2024-02-29", "2025-02-15", "2024-01-31"])("fully extinguishes complete irregular streams starting %s", (effectiveDate) => {
    const input = { ...loan, startDate: "2023-12-01" };
    const cashFlows = dates.filter(date => date >= effectiveDate)
      .map((date, i) => ({ date, amount: i % 2 ? 1200 : 700, sourceReference: "Irregular rentals" }));
    const change = { ...amendment, effectiveDate, cashFlows };
    const result = applyLeaseChanges(input, capitalLeaseBaseSchedule(input), [change]);
    const rentals = result.schedule.filter(row => row.date >= leaseDate(effectiveDate) && row.payment > 0);
    expect(rentals.map(row => row.payment)).toEqual(cashFlows.map(flow => flow.amount));
    expect(rentals.at(-1)!.balance).toBe(0);
    expect(rentals.reduce((sum, row) => sum + row.principal, 0)).toBeCloseTo(result.leaseChangeImpacts[0].liabilityAfter, 7);
  });
});
