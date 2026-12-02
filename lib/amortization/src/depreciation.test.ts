import { describe, expect, it } from "vitest";
import { depreciationIssues, depreciationSchedule, selectedAssetPolicy, type DepreciationPolicy, type AssetPolicyAdoption } from "./depreciation";
import { applyLeaseChanges, capitalLeaseBaseSchedule, leaseChangedAssetSchedule, type LeaseChangeLoan, type LeaseChange } from "./lease-changes";
const sl: DepreciationPolicy = { method: "straight_line", usefulLifeYears: 10, decliningRate: null, salvage: 10000, convention: "months_including_in_service" };
describe("validated book depreciation policies", () => {
  it.each([
    ["months_including_in_service", 2250], ["half_year", 4500], ["full_year", 9000],
    ["actual_days", 9000 * 78 / 366],
  ] as const)("supports %s without assuming a tax convention", (convention, expected) => {
    const rows = depreciationSchedule(100000, "2024-10-15", { ...sl, convention }, 11, 31);
    expect(rows[0].depreciation).toBeCloseTo(expected, 7);
    expect(rows.at(-1)?.closingNbv).toBeCloseTo(10000, 7);
    for (let i = 1; i < rows.length; i++) expect(rows[i].openingNbv).toBeCloseTo(rows[i - 1].closingNbv, 8);
  });
  it("handles a September year end, partial first FY and an independent declining rate", () => {
    const rows = depreciationSchedule(80000, "2024-07-15", { ...sl, method: "declining_balance", decliningRate: 12, salvage: 5000 }, 8, 30);
    expect(rows[0]).toMatchObject({ fiscalYear: 2024, depreciation: 2400, closingNbv: 77600 });
    expect(rows[1].depreciation).toBeCloseTo(9312);
    expect(rows.every(r => r.closingNbv >= 5000)).toBe(true);
  });
  it("distinguishes missing inputs from valid zero and rejects impossible evidence", () => {
    expect(depreciationSchedule(0, "2024-01-01", { ...sl, salvage: 0 }, 11, 31)[0].closingNbv).toBe(0);
    for (const [cost, date, policy] of [
      [null, "2024-01-01", sl], [10000, null, sl], [100000, "2024-02-30", sl],
      [100000, "2024-01-01", { ...sl, usefulLifeYears: null }],
      [100000, "2024-01-01", { ...sl, method: "declining_balance", decliningRate: 0 }],
      [100, "2024-01-01", sl],
    ] as Array<[number | null, string | null, DepreciationPolicy]>) {
      expect(depreciationIssues(cost, date, policy).length).toBeGreaterThan(0);
    }
  });
  it("selects only deliberately adopted versions applicable to the reporting date", () => {
    const a = { ...sl, version: 1, effectiveYearEnd: "2025-09-30" } as AssetPolicyAdoption;
    expect(selectedAssetPolicy([a], "2024-09-30")).toBeNull();
    expect(selectedAssetPolicy([a, { ...a, version: 2, decliningRate: 12 }], "2025-09-30")?.version).toBe(2);
  });
  it("makes the legacy leap-calendar convention explicit instead of silently replacing reviewed results", () => {
    const p = { ...sl, salvage: 0 };
    expect(depreciationSchedule(120000, "2023-02-01", p, 1, 29, true)[0].depreciation).toBe(2000);
    expect(depreciationSchedule(120000, "2023-02-01", p, 1, 29)[0].depreciation).toBe(1000);
  });
  it("preserves retained-asset recognition through a buyout with a supported policy", () => {
    const policy: AssetPolicyAdoption = { ...sl, usefulLifeYears: 5, salvage: 1000, cost: 12000, landCost: 0,
      version: 1, effectiveYearEnd: "2025-12-31", inServiceDate: "2025-01-01", assetKey: "machine", sourceReference: "Policy", rationale: "Explicit reassessment", adoptedAt: "2025-12-31", adoptedBy: "Reviewer" };
    const loan: LeaseChangeLoan = { isCapitalLease: true, transferOfOwnership: true, principal: 12000, interestRate: 0, amortizationYears: 1, termYears: 1,
      startDate: "2025-01-01", paymentFrequency: "monthly", paymentOverride: 1000, assetCost: 12000, assetUsefulLife: 5, fiscalYearEnd: "2025-12-31", assetPolicyAdoptions: [policy] };
    const change: LeaseChange = { kind: "buyout", effectiveDate: "2025-07-01", sameDayPayment: "replace", sourceReference: "Executed buyout", rationale: "Asset acquired",
      cashFlows: [], settlementPrincipal: 6000, settlementInterest: 0, settlementInterestTreatment: "separate", fees: 0, feeTreatment: "expense", tax: 0, taxTreatment: "excluded",
      ownership: "owned", remainingAssetLifeMonths: 24, issues: [], resolvedIssues: [] };
    const result = applyLeaseChanges(loan, capitalLeaseBaseSchedule(loan), [change]);
    expect(result.schedule.at(-1)?.balance).toBe(0);
    const rows = leaseChangedAssetSchedule(loan, result.leaseChangeImpacts, 11, 31);
    expect(rows[0].closingNbv).toBeGreaterThan(0);
    expect(rows[0].disposals).toBe(0);
    expect(rows.at(-1)?.closingNbv).toBeCloseTo(1000, 5);
  });
  it.each([
    ["half_year", "straight_line", "owned"], ["half_year", "straight_line", "returned"],
    ["actual_days", "straight_line", "owned"], ["half_year", "declining_balance", "returned"],
  ] as const)("ties %s / %s / %s buyout journal amounts to the September asset schedule", (convention, method, ownership) => {
    const policy: AssetPolicyAdoption = { ...sl, method, convention, usefulLifeYears: 5, decliningRate: method === "declining_balance" ? 12 : null,
      salvage: 0, cost: 12000, landCost: 0, version: 1, effectiveYearEnd: "2025-09-30", inServiceDate: "2025-07-01",
      assetKey: "machine", sourceReference: "PPE-1", rationale: "Documented fiscal convention", adoptedAt: "2025-09-30", adoptedBy: "Reviewer" };
    const loan: LeaseChangeLoan = { isCapitalLease: true, transferOfOwnership: true, principal: 12000, interestRate: 0, amortizationYears: 1, termYears: 1,
      startDate: "2025-07-01", paymentFrequency: "monthly", paymentOverride: 1000, assetCost: 12000, assetUsefulLife: 5,
      fiscalYearEnd: "2026-09-30", assetPolicyAdoptions: [policy] };
    const change: LeaseChange = { kind: "buyout", effectiveDate: "2025-10-01", sameDayPayment: "replace", sourceReference: "Buyout",
      rationale: "Actual settlement", cashFlows: [], settlementPrincipal: 10000, settlementInterest: 0, settlementInterestTreatment: "separate",
      fees: 0, feeTreatment: "expense", tax: 0, taxTreatment: "excluded", ownership, remainingAssetLifeMonths: ownership === "owned" ? 24 : undefined,
      issues: [], resolvedIssues: [] };
    const result = applyLeaseChanges(loan, capitalLeaseBaseSchedule(loan), [change]);
    const impact = result.leaseChangeImpacts[0];
    const expected = depreciationSchedule(12000, policy.inServiceDate, policy, 8, 30)[0];
    expect(impact.assetBefore).toBeCloseTo(expected.closingNbv, 6);
    if (ownership === "returned") {
      expect(impact.lines.find(l => l.account === "Loss on leased asset disposal")?.debit).toBeCloseTo(expected.closingNbv, 2);
    } else {
      const gross = impact.lines.find(l => l.account === "Owned asset")!.debit;
      const accumulated = impact.lines.find(l => l.account === "Accumulated depreciation — owned asset")!.credit;
      expect(gross - accumulated).toBeCloseTo(expected.closingNbv, 2);
    }
    const lines = structuredClone(impact.lines);
    const support = leaseChangedAssetSchedule(loan, result.leaseChangeImpacts, 8, 30);
    expect(support.find(r => r.fiscalYear === 2025)?.closingNbv).toBeCloseTo(expected.closingNbv, 6);
    expect(impact.lines).toEqual(lines);
  });
});
