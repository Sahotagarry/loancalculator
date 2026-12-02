import { describe, expect, it } from "vitest";
import { addMonths } from "date-fns";
import { applyLeaseChanges, capitalLeaseBaseSchedule, leaseChangedAssetSchedule, type LeaseChange, type LeaseChangeLoan } from "./lease-changes";
import { normalizeLeaseEnding } from "./lease-ending";
import type { AssetPolicyAdoption } from "./depreciation";

const loan: LeaseChangeLoan = { isCapitalLease: true, principal: 12000, downPayment: 0, interestRate: 0,
  amortizationYears: 1, termYears: 1, startDate: "2025-01-01", paymentFrequency: "monthly",
  paymentOverride: 1000, assetCost: 12000, assetUsefulLife: 3 };
const baseline = capitalLeaseBaseSchedule(loan);
const amendment: LeaseChange = { kind: "amendment", effectiveDate: "2025-07-01", sameDayPayment: "replace",
  sourceReference: "Executed amending agreement section 2", rationale: "Remaining payments changed; original lease continues.",
  cashFlows: Array.from({ length: 9 }, (_, i) => ({ date: addMonths(new Date("2025-07-01"), i).toISOString().slice(0, 10), amount: 800, sourceReference: "Section 2" })),
  settlementPrincipal: 0, settlementInterest: 0, fees: 0, feeTreatment: "expense", tax: 0, taxTreatment: "excluded",
  ownership: "unchanged", issues: [], resolvedIssues: [], id: "amendment", confirmedAt: "2025-06-30", confirmedBy: "reviewer" };
const buyout: LeaseChange = { ...amendment, kind: "buyout", cashFlows: [], settlementPrincipal: 5500,
  settlementInterestTreatment: "separate", ownership: "owned", remainingAssetLifeMonths: 24, id: "buyout" };
const calculate = (c: LeaseChange[], input = loan) => applyLeaseChanges(input, capitalLeaseBaseSchedule(input), c);

// Explicit calendar anniversaries on each amendment's fixed date axis, not
// the engine's date/fraction or PV helpers. Accrual uses axis differences.
// From Feb 29 to Mar 31: 1 + 2/31 months. From Feb 28 to Mar 31:
// 1 + 3/31 months. A Jan 31 anniversary truncates to Feb 28 (29 in 2024).
function shortMonthOracle(leapDay: boolean) {
  const firstDates = ["2024-03-31", "2024-04-30", "2024-05-31", "2024-06-30", "2024-07-31",
    "2024-08-31", "2024-09-30", "2024-10-31", "2024-11-30", "2024-12-31",
    "2025-01-31", "2025-02-28", "2025-03-31"];
  const secondDates = ["2025-02-28", "2025-03-31", "2025-04-30", "2025-05-31", "2025-06-30",
    "2025-07-31", "2025-08-31", "2025-09-30", "2025-10-31", "2025-11-30", "2025-12-31",
    "2026-01-31", "2026-02-28", "2026-03-31"];
  const leapExponents = [1 + 2 / 31, 2 + 1 / 30, 3 + 2 / 31, 4 + 1 / 30, 5 + 2 / 31,
    6 + 2 / 31, 7 + 1 / 30, 8 + 2 / 31, 9 + 1 / 30, 10 + 2 / 31, 11 + 2 / 30, 12, 13 + 2 / 31];
  const firstExponents = leapDay ? leapExponents : [1 + 16 / 31, 2 + 15 / 30, 3 + 16 / 31,
    4 + 15 / 30, 5 + 16 / 31, 6 + 16 / 31, 7 + 15 / 30, 8 + 16 / 31,
    9 + 15 / 30, 10 + 16 / 31, 11 + 16 / 31, 12 + 13 / 28, 13 + 16 / 31];
  const secondExponents = [13 / 28, 1 + 16 / 31, 2 + 15 / 30, 3 + 16 / 31, 4 + 15 / 30,
    5 + 16 / 31, 6 + 16 / 31, 7 + 15 / 30, 8 + 16 / 31, 9 + 15 / 30, 10 + 16 / 31,
    11 + 16 / 31, 12 + 13 / 28, 13 + 16 / 31];
  const growth = (months: number) => 1.005 ** months;
  const pv = (amount: number, exponents: number[]) => exponents.reduce((sum, months) => sum + amount / growth(months), 0);
  const rentals: Array<{ date: string; payment: number; principal: number; interest: number; balance: number }> = [];
  let balance = 36000;
  const pay = (date: string, payment: number, months: number) => {
    const interest = balance * (growth(months) - 1), principal = payment - interest;
    balance -= principal;
    rentals.push({ date, payment, principal, interest, balance });
  };
  if (leapDay) pay("2024-02-28", 1000, 1);
  const firstAccrual = balance * (growth(leapDay ? 1 / 29 : 15 / 29) - 1);
  const firstBefore = balance + firstAccrual, firstPv = pv(1100, firstExponents);
  balance = firstPv;
  const firstGaps = firstExponents.map((value, i) => value - (firstExponents[i - 1] ?? 0));
  firstDates.slice(0, 11).forEach((date, i) => pay(date, 1100, firstGaps[i]));
  const secondAccrual = balance * (growth((leapDay ? 11 + 17 / 30 : 12) - firstExponents[10]) - 1), secondBefore = balance + secondAccrual;
  const secondPv = pv(1000, secondExponents);
  balance = secondPv;
  const secondGaps = secondExponents.map((value, i) => value - (secondExponents[i - 1] ?? 0));
  secondDates.slice(0, 12).forEach((date, i) => pay(date, 1000, secondGaps[i]));
  return { firstDates, secondDates, rentals, firstAccrual, firstBefore, firstPv, secondAccrual,
    secondBefore, secondPv, settlementOpening: balance, settlementAccrual: balance * (growth(12 - secondExponents[11]) - 1) };
}

describe("capital lease amendments and actual settlements", () => {
  it("leaves an unconfirmed/draft-free original numerically unchanged", () => {
    expect(applyLeaseChanges(loan, baseline).schedule).toEqual(baseline.schedule);
    expect(applyLeaseChanges(loan, baseline).totalPayment).toBe(baseline.totalPayment);
  });
  it("extends payments prospectively and preserves every historical row", () => {
    const result = calculate([amendment]);
    const history = baseline.schedule.filter(r => r.date < new Date(amendment.effectiveDate));
    expect(result.schedule.slice(0, history.length)).toEqual(history);
    expect(result.schedule.at(-1)?.date.toISOString().slice(0, 10)).toBe("2026-03-01");
    expect(result.schedule.at(-1)?.balance).toBeCloseTo(0, 6);
    expect(result.leaseChangeImpacts[0]).toMatchObject({ liabilityBefore: 6000, liabilityAfter: 7200, assetAdjustment: 1200 });
  });
  it("assigns a same-day rental exactly once when replaced", () => {
    const rows = calculate([amendment]).schedule.filter(r => r.date.toISOString().startsWith("2025-07-01"));
    expect(rows.reduce((sum, r) => sum + r.payment, 0)).toBe(800);
  });
  it("retains a separately paid same-day rental before settlement", () => {
    const r = calculate([{ ...buyout, sameDayPayment: "after" }]);
    expect(r.leaseChangeImpacts[0].liabilityBefore).toBe(5000);
    expect(r.schedule.filter(r => r.date.toISOString().startsWith("2025-07-01")).reduce((s, r) => s + r.payment, 0)).toBe(6500);
  });
  it("recognizes settlements below carrying value separately from cash principal", () => {
    const r = calculate([buyout]);
    expect(r.leaseChangeImpacts[0]).toMatchObject({ liabilityBefore: 6000, gainLoss: -500 });
    expect(r.schedule.at(-1)).toMatchObject({ payment: 5500, principal: 5500, balance: 0 });
    expect(r.schedule.reduce((s, row) => s + (row.liabilityAdjustment ?? 0) - row.principal, 12000)).toBeCloseTo(0);
    expect(r.leaseChangeImpacts[0].lines.find(l => l.account === "Settlement loss / (gain)")?.credit).toBe(500);
  });
  it("recognizes a settlement loss above carrying value", () => {
    expect(calculate([{ ...buyout, settlementPrincipal: 6500 }]).leaseChangeImpacts[0].gainLoss).toBe(500);
  });
  it("separates interest, fees and recoverable taxes from liability principal", () => {
    const r = calculate([{ ...buyout, settlementInterest: 120, fees: 80, tax: 40, taxTreatment: "recoverable" }]);
    expect(r.leaseChangeImpacts[0].cash).toBe(5740);
    expect(r.schedule.at(-1)).toMatchObject({ payment: 5620, principal: 5500, interest: 120 });
    expect(r.leaseChangeImpacts[0].lines.find(l => l.account === "Recoverable tax")?.debit).toBe(40);
  });
  it("reclassifies both original cost and accumulated depreciation when ownership transfers", () => {
    const r = calculate([{ ...buyout, fees: 80, feeTreatment: "asset", tax: 40, taxTreatment: "nonrecoverable" }]);
    const impact = r.leaseChangeImpacts[0];
    const ownedCost = impact.lines.filter(l => l.account === "Owned asset").reduce((s, l) => s + l.debit - l.credit, 0);
    const ownedAccumulated = impact.lines.find(l => l.account === "Accumulated depreciation — owned asset")!.credit;
    expect(impact.lines.find(l => l.account === "Accumulated depreciation — leased asset")!.debit).toBe(ownedAccumulated);
    expect(ownedCost - ownedAccumulated).toBeCloseTo(impact.assetAfter!);
    expect(impact.lines.reduce((s, l) => s + l.debit - l.credit, 0)).toBeCloseTo(0);
  });
  it("clears disposed asset contra balances without reversing historical depreciation expense", () => {
    const r = calculate([{ ...buyout, ownership: "returned" }]);
    const year = leaseChangedAssetSchedule(loan, r.leaseChangeImpacts, 11, 31)[0];
    expect(year.accumulated).toBe(0);
    expect(year.closingNbv).toBe(0);
    expect(year.depreciation).toBeCloseTo(2000);
  });
  it("capitalizes only designated costs and nonrecoverable tax on owned assets", () => {
    const r = calculate([{ ...buyout, fees: 80, feeTreatment: "asset", tax: 40, taxTreatment: "nonrecoverable" }]);
    expect(r.leaseChangeImpacts[0].assetAdjustment).toBe(120);
    expect(r.leaseChangeImpacts[0].assetAfter! - r.leaseChangeImpacts[0].assetBefore!).toBe(120);
  });
  it("derecognizes a returned asset rather than assuming purchase", () => {
    const r = calculate([{ ...buyout, ownership: "returned", remainingAssetLifeMonths: undefined }]);
    expect(r.leaseChangeImpacts[0].assetAfter).toBe(0);
    expect(r.leaseChangeImpacts[0].lines.some(l => l.account === "Loss on leased asset disposal")).toBe(true);
    const years = leaseChangedAssetSchedule(loan, r.leaseChangeImpacts, 11, 31);
    expect(years.at(-1)?.closingNbv).toBe(0);
    // Calling depreciation again cannot duplicate journal lines or the disposal loss.
    const count = r.leaseChangeImpacts[0].lines.length;
    leaseChangedAssetSchedule(loan, r.leaseChangeImpacts, 11, 31);
    expect(r.leaseChangeImpacts[0].lines).toHaveLength(count);
  });
  it("preserves prior-year depreciation and prospectively revises remaining life", () => {
    const nextYear = { ...amendment, effectiveDate: "2026-01-01", cashFlows: amendment.cashFlows.map(f => ({ ...f, date: f.date.replace("2025", "2026").replace("2026-01", "2027-01").replace("2026-02", "2027-02").replace("2026-03", "2027-03") })) };
    // A nonzero original residual ensures the agreement remains measurable after rentals.
    const original = { ...loan, amortizationYears: 3, paymentOverride: 333.333333 };
    const r = calculate([nextYear], original);
    const years = leaseChangedAssetSchedule(original, r.leaseChangeImpacts, 11, 31);
    expect(years.find(y => y.fiscalYear === 2025)?.depreciation).toBeCloseTo(4000);
  });
  it("replaces the original required maturity residual with actual settlement once", () => {
    const ending = normalizeLeaseEnding({ version: 1, kind: "mandatory_payment", amount: 2000, basis: "stated", source: "Final payment clause", settlementMonth: 12, issues: [], status: "reviewed", taxTreatment: "excluded", discountRate: 0 }, 12);
    const original = { ...loan, principal: 14000, leaseEndingTerms: ending };
    const c = { ...buyout, effectiveDate: "2026-01-01", settlementPrincipal: 2100, settlementInterestTreatment: "included_in_principal" as const, sameDayPayment: "after" as const };
    const r = calculate([c], original);
    expect(r.schedule.at(-1)?.balance).toBe(0);
    expect(r.schedule.reduce((s, row) => s + row.payment, 0)).toBe(14100);
    expect(r.leaseChangeImpacts[0].gainLoss).toBe(100);
  });
  it("does not double-count separately paid interest between rental dates", () => {
    const original = { ...loan, interestRate: 6, amortizationYears: 2, paymentOverride: 600 };
    const r = calculate([{ ...buyout, effectiveDate: "2025-07-15", settlementInterest: 20 }], original);
    expect(r.schedule.at(-1)?.interest).toBe(20);
    expect(r.schedule.at(-2)?.interest).toBe(0);
    expect(r.leaseChangeImpacts[0].lines.filter(l => l.account.startsWith("Interest expense")).reduce((s, l) => s + l.debit, 0)).toBe(20);
  });
  it.each([5500, 10, 0])("allocates an all-in settlement of %s without expensing paid accrual twice", settlementPrincipal => {
    const original = { ...loan, interestRate: 6, amortizationYears: 2, paymentOverride: 600 };
    const c = { ...buyout, effectiveDate: "2025-07-15", settlementPrincipal,
      settlementInterestTreatment: "included_in_principal" as const };
    const evidence = JSON.stringify(c);
    const r = calculate([c], original), impact = r.leaseChangeImpacts[0];
    const history = capitalLeaseBaseSchedule(original).schedule.filter(row => row.date < new Date(c.effectiveDate));
    const paidInterest = Math.min(settlementPrincipal, impact.accruedInterest);
    expect(impact.accruedInterest).toBeGreaterThan(10);
    expect(r.schedule.slice(0, history.length)).toEqual(history);
    expect(r.schedule.at(-1)).toMatchObject({ payment: settlementPrincipal,
      principal: settlementPrincipal - paidInterest, interest: paidInterest, balance: 0 });
    expect(r.schedule.at(-2)?.interest).toBeCloseTo(impact.accruedInterest - paidInterest);
    expect(r.totalInterest).toBeCloseTo(history.reduce((sum, row) => sum + row.interest, 0) + impact.accruedInterest);
    expect(impact.lines.filter(l => l.account.startsWith("Interest expense")).reduce((sum, l) => sum + l.debit, 0))
      .toBeCloseTo(impact.accruedInterest, 2);
    expect(r.schedule.reduce((sum, row) => sum + (row.liabilityAdjustment ?? 0) - row.principal, 12000)).toBeCloseTo(0);
    expect(impact.lines.reduce((sum, l) => sum + l.debit - l.credit, 0)).toBeCloseTo(0);
    expect(JSON.stringify(c)).toBe(evidence);
    expect(calculate(JSON.parse(JSON.stringify([c])), original)).toEqual(r);
  });
  it.each(["owned", "returned"] as const)("keeps %s buyout accounting on its historical adoption basis", ownership => {
    const policy: AssetPolicyAdoption = { version: 1, effectiveYearEnd: "2024-12-31", inServiceDate: "2024-01-01",
      method: "straight_line", usefulLifeYears: 3, decliningRate: null, salvage: 0,
      convention: "months_including_in_service", cost: 12000, landCost: 0, assetKey: "asset",
      sourceReference: "Original depreciation assessment", rationale: "Supported life", adoptedAt: "2024-12-31", adoptedBy: "Reviewer" };
    const original = { ...loan, startDate: "2024-01-01", amortizationYears: 3, termYears: 3,
      transferOfOwnership: true, paymentOverride: 350, fiscalYearEnd: "2025-12-31", assetPolicyAdoptions: [policy] };
    const c = { ...buyout, ownership };
    const historical = calculate([c], original);
    const later = { ...original, fiscalYearEnd: "2026-12-31", assetPolicyAdoptions: [policy,
      { ...policy, version: 2, effectiveYearEnd: "2026-12-31", usefulLifeYears: 5 }] };
    const evidence = JSON.stringify(later);
    const reassessed = calculate([c], later);
    expect(historical.leaseChangeImpacts[0].assetBefore).toBeCloseTo(6000);
    expect(reassessed.leaseChangeImpacts).toEqual(historical.leaseChangeImpacts);
    expect(reassessed.schedule).toEqual(historical.schedule);
    const entries = structuredClone(reassessed.leaseChangeImpacts);
    leaseChangedAssetSchedule(later, reassessed.leaseChangeImpacts, 11, 31);
    expect(reassessed.leaseChangeImpacts).toEqual(entries);
    expect(JSON.stringify(later)).toBe(evidence);
    // A supported adoption already effective at the event must still be used.
    const applicable = calculate([c], { ...later, assetPolicyAdoptions: [
      { ...policy, usefulLifeYears: 2 }, later.assetPolicyAdoptions[1],
    ] });
    expect(applicable.leaseChangeImpacts[0].assetBefore).toBeCloseTo(3000);
  });
  it("uses immutable JSON evidence consistently after reload", () => {
    expect(calculate(JSON.parse(JSON.stringify([amendment])))).toEqual(calculate([amendment]));
  });
  it.each(["owned", "returned"] as const)("preserves successive amendment journals through a %s buyout and March year-end adoptions", ownership => {
    const policy: AssetPolicyAdoption = { version: 1, effectiveYearEnd: "2024-03-31", inServiceDate: "2024-01-01",
      method: "straight_line", usefulLifeYears: 3, decliningRate: null, salvage: 0,
      convention: "months_including_in_service", cost: 12000, landCost: 0, assetKey: "successive-asset",
      sourceReference: "Asset register and useful-life assessment", rationale: "Supported life",
      adoptedAt: "2024-03-31", adoptedBy: "Reviewer" };
    const policies = [policy, ...[4, 5, 8].map((life, i) => ({ ...policy, version: i + 2,
      effectiveYearEnd: `${2025 + i}-03-31`, usefulLifeYears: life, adoptedAt: `${2025 + i}-03-31` }))];
    const flows = (start: string, length: number, amount: number) => Array.from({ length }, (_, i) => ({
      date: addMonths(new Date(`${start}T00:00:00`), i).toISOString().slice(0, 10), amount, sourceReference: "Executed payment schedule",
    }));
    const changes: LeaseChange[] = [
      { ...amendment, id: "first", effectiveDate: "2024-07-01", confirmedAt: "2024-07-01",
        cashFlows: flows("2024-07-01", 30, 1100), remainingAssetLifeMonths: 36 },
      { ...amendment, id: "second", effectiveDate: "2025-07-01", confirmedAt: "2025-07-01",
        cashFlows: flows("2025-07-01", 18, 1000), remainingAssetLifeMonths: 30 },
      { ...buyout, id: "final", effectiveDate: "2026-07-01", confirmedAt: "2026-07-01", ownership,
        fees: 80, feeTreatment: ownership === "owned" ? "asset" : "expense", tax: 40,
        taxTreatment: ownership === "owned" ? "nonrecoverable" : "recoverable" },
    ];
    const input = { ...loan, principal: 36000, startDate: "2024-01-01", amortizationYears: 3, termYears: 3,
      transferOfOwnership: true, fiscalYearEnd: "2027-03-31", assetPolicyAdoptions: policies };
    const evidence = JSON.stringify({ input, changes });
    const stages = changes.map((_, index) => calculate(changes.slice(0, index + 1), {
      ...input, fiscalYearEnd: `${2025 + index}-03-31`, assetPolicyAdoptions: policies.slice(0, index + 1),
    }));
    const final = stages[2], reassessed = calculate(changes, input);
    // Each event has its own applicable basis: 3, 4, then 5 years, never the later 8-year basis.
    for (const [index, before] of [10000, 9000, 4440].entries()) {
      expect(final.leaseChangeImpacts[index].assetBefore).toBeCloseTo(before, 8);
      expect(final.leaseChangeImpacts[index]).toEqual(stages[index].leaseChangeImpacts[index]);
      const after = index < 2 ? [13000, 7200][index] : ownership === "owned" ? 4560 : 0;
      expect(final.leaseChangeImpacts[index].assetAfter).toBeCloseTo(after, 8);
      if (index > 0) {
        const cutoff = new Date(`${changes[index].effectiveDate}T00:00:00`);
        expect(stages[index].schedule.filter(r => r.date < cutoff))
          .toEqual(stages[index - 1].schedule.filter(r => r.date < cutoff));
        expect(stages[index].leaseChangeImpacts.slice(0, index)).toEqual(stages[index - 1].leaseChangeImpacts);
      }
    }
    expect(final.leaseChangeImpacts.map(i => [i.liabilityBefore, i.liabilityAfter, i.assetAdjustment]))
      .toEqual([[30000, 33000, 3000], [19800, 18000, -1800], [6000, 0, ownership === "owned" ? 120 : 0]]);
    expect(final.leaseChangeImpacts[2].gainLoss).toBeCloseTo(ownership === "owned" ? -500 : 3940);
    const buyoutLines = final.leaseChangeImpacts[2].lines;
    expect(buyoutLines.find(l => l.account === "Leased asset")?.credit).toBeCloseTo(13200, 8);
    expect(buyoutLines.find(l => l.account === "Accumulated depreciation — leased asset")?.debit).toBeCloseTo(8760, 8);
    if (ownership === "owned") {
      expect(buyoutLines.find(l => l.account === "Accumulated depreciation — owned asset")?.credit).toBeCloseTo(8760, 8);
    } else {
      expect(buyoutLines.find(l => l.account === "Loss on leased asset disposal")?.debit).toBeCloseTo(4440, 8);
      expect(buyoutLines.some(l => l.account === "Owned asset")).toBe(false);
    }
    for (const impact of final.leaseChangeImpacts) {
      expect(impact.lines.reduce((s, l) => s + l.debit - l.credit, 0)).toBeCloseTo(0, 8);
      expect(impact.lines.filter(l => l.account === "Cash").reduce((s, l) => s + l.credit - l.debit, 0)).toBe(impact.cash);
    }
    // 31,200 rentals + 5,500 settlement principal; net noncash liability increase is 700.
    expect(final.totalPayment).toBe(36700);
    expect(final.totalInterest).toBe(0);
    expect(final.schedule.reduce((s, r) => s + (r.liabilityAdjustment ?? 0), 0)).toBe(700);
    let balance = 36000;
    for (const row of final.schedule) {
      balance += (row.liabilityAdjustment ?? 0) - row.principal;
      expect(row.balance).toBeCloseTo(balance, 8);
    }
    expect(balance).toBe(0);
    expect(final.leaseChangeImpacts.reduce((s, i) => s + i.cash, 31200)).toBe(36820);
    expect(final.schedule.filter(r => r.date.toISOString().startsWith("2026-07-01"))
      .reduce((s, r) => s + r.payment, 0)).toBe(5500); // Replaced rental is not also paid.
    expect(reassessed.leaseChangeImpacts).toEqual(final.leaseChangeImpacts);
    expect(reassessed.schedule).toEqual(final.schedule);
    const historicalRows = leaseChangedAssetSchedule({ ...input, assetPolicyAdoptions: policies.slice(0, 3) },
      final.leaseChangeImpacts, 2, 31);
    const reportingRows = leaseChangedAssetSchedule(input, reassessed.leaseChangeImpacts, 2, 31);
    expect(historicalRows.find(r => r.fiscalYear === 2027)?.closingNbv).toBeCloseTo(ownership === "owned" ? 2850 : 0);
    expect(reportingRows.find(r => r.fiscalYear === 2027)?.closingNbv).toBeCloseTo(ownership === "owned" ? 2962.5 : 0);
    for (const row of [...historicalRows, ...reportingRows]) {
      expect(row.openingNbv + row.additions - row.disposals - row.depreciation).toBeCloseTo(row.closingNbv, 8);
    }
    expect(reassessed.leaseChangeImpacts).toEqual(final.leaseChangeImpacts);
    expect(calculate(JSON.parse(JSON.stringify(changes)), JSON.parse(JSON.stringify(input)))).toEqual(reassessed);
    expect(JSON.stringify({ input, changes })).toBe(evidence);
  });
  it.each([
    ["mid-month separate", "2026-07-15", "separate", 5500, 20],
    ["mid-month all-in", "2026-07-15", "included_in_principal", 5500, 0],
    ["mid-month below accrual", "2026-07-15", "included_in_principal", 10, 0],
    ["separately paid same-day rental", "2026-07-01", "separate", 5500, 0],
  ] as const)("reconciles positive-rate successive amendments with %s", (_label, date, treatment, settlement, separateInterest) => {
    const policy: AssetPolicyAdoption = { version: 1, effectiveYearEnd: "2024-03-31", inServiceDate: "2024-01-01",
      method: "straight_line", usefulLifeYears: 3, decliningRate: null, salvage: 0,
      convention: "months_including_in_service", cost: 12000, landCost: 0, assetKey: "interest-chain",
      sourceReference: "Asset register", rationale: "Supported useful life", adoptedAt: "2024-03-31", adoptedBy: "Reviewer" };
    const policies = [policy, ...[4, 5, 8].map((life, i) => ({ ...policy, version: i + 2,
      effectiveYearEnd: `${2025 + i}-03-31`, adoptedAt: `${2025 + i}-03-31`, usefulLifeYears: life }))];
    const flows = (start: string, count: number, amount: number) => Array.from({ length: count }, (_, i) => ({
      date: addMonths(new Date(`${start}T00:00:00`), i).toISOString().slice(0, 10), amount, sourceReference: "Executed schedule",
    }));
    const changes: LeaseChange[] = [
      { ...amendment, id: "first", effectiveDate: "2024-07-01", cashFlows: flows("2024-07-01", 30, 1100), remainingAssetLifeMonths: 36 },
      { ...amendment, id: "second", effectiveDate: "2025-07-01", cashFlows: flows("2025-07-01", 18, 1000), remainingAssetLifeMonths: 30 },
      { ...buyout, id: "final", effectiveDate: date, sameDayPayment: "after", settlementPrincipal: settlement,
        settlementInterestTreatment: treatment, settlementInterest: separateInterest, fees: 80, feeTreatment: "asset",
        tax: 40, taxTreatment: "nonrecoverable" },
    ];
    const input = { ...loan, principal: 36000, interestRate: 6, startDate: "2024-01-01", amortizationYears: 3, termYears: 3,
      transferOfOwnership: true, fiscalYearEnd: "2027-03-31", assetPolicyAdoptions: policies };
    const evidence = JSON.stringify({ input, changes });
    // Independent annuity-due PVs and cash ledger, not values derived from the engine's impacts.
    const rate = 0.005;
    const pv = (amount: number, count: number) => amount * (1 - (1 + rate) ** -count) / rate * (1 + rate);
    const expectedRentals: Array<{ payment: number; interest: number; principal: number; balance: number }> = [];
    let balance = 36000;
    const rental = (payment: number, interest: number) => {
      const principal = payment - interest;
      balance -= principal;
      expectedRentals.push({ payment, interest, principal, balance });
    };
    for (let i = 0; i < 6; i++) rental(1000, balance * rate);
    const firstBefore = balance, firstAccrual = balance * rate;
    balance = pv(1100, 30);
    for (let i = 0; i < 12; i++) rental(1100, i === 0 ? 0 : balance * rate);
    const secondBefore = balance, secondAccrual = balance * rate;
    balance = pv(1000, 18);
    for (let i = 0; i < 13; i++) rental(1000, i === 0 ? 0 : balance * rate);
    const settlementOpening = balance;
    const accrual = balance * ((1 + rate) ** (date.endsWith("15") ? 14 / 31 : 0) - 1);
    const included = treatment === "included_in_principal" ? Math.min(settlement, accrual) : 0;
    const paidInterest = separateInterest + included, paidPrincipal = settlement - included;
    const noncash = firstAccrual + secondAccrual + (treatment === "included_in_principal" ? accrual - included : 0);
    if (settlement === 10) expect(accrual).toBeGreaterThan(settlement);
    const stages = changes.map((_, i) => calculate(changes.slice(0, i + 1), {
      ...input, fiscalYearEnd: `${2025 + i}-03-31`, assetPolicyAdoptions: policies.slice(0, i + 1),
    }));
    const result = calculate(changes, input), impacts = result.leaseChangeImpacts;
    expect(impacts).toEqual(stages[2].leaseChangeImpacts);
    for (let i = 0; i < 3; i++) {
      expect(impacts[i]).toEqual(stages[i].leaseChangeImpacts[i]);
      expect(impacts[i].lines.reduce((sum, line) => sum + line.debit - line.credit, 0)).toBeCloseTo(0, 8);
      if (i > 0) expect(stages[i].schedule.filter(row => row.date < new Date(`${changes[i].effectiveDate}T00:00:00`)))
        .toEqual(stages[i - 1].schedule.filter(row => row.date < new Date(`${changes[i].effectiveDate}T00:00:00`)));
    }
    const rentals = result.schedule.filter(row => row.payment > 0 && row.rowType !== "lease_buyout");
    expect(rentals).toHaveLength(31);
    rentals.forEach((row, i) => {
      for (const key of ["payment", "interest", "principal", "balance"] as const) expect(row[key]).toBeCloseTo(expectedRentals[i][key], 8);
    });
    expect(impacts[0].liabilityBefore).toBeCloseTo(firstBefore + firstAccrual, 8);
    expect(impacts[1].liabilityBefore).toBeCloseTo(secondBefore + secondAccrual, 8);
    expect(impacts[2].liabilityBefore).toBeCloseTo(settlementOpening + (treatment === "included_in_principal" ? accrual : 0), 8);
    expect(impacts[2].accruedInterest).toBeCloseTo(accrual, 8);
    expect(impacts[2].principalPaid).toBeCloseTo(paidPrincipal, 8);
    expect(impacts[2].interestPaid).toBeCloseTo(paidInterest, 8);
    expect(impacts[2].gainLoss).toBeCloseTo(settlement - settlementOpening - (treatment === "included_in_principal" ? accrual : 0), 8);
    const settlementRow = result.schedule.at(-1)!;
    expect(settlementRow.payment).toBe(settlement + separateInterest);
    expect(settlementRow.principal).toBeCloseTo(paidPrincipal, 8);
    expect(settlementRow.interest).toBeCloseTo(paidInterest, 8);
    expect(result.schedule.at(-2)?.interest).toBeCloseTo(treatment === "included_in_principal" ? accrual - included : 0, 8);
    expect(result.schedule.filter(row => row.payment === 0).reduce((sum, row) => sum + row.interest, 0)).toBeCloseTo(noncash, 8);
    const rentalInterest = expectedRentals.reduce((sum, row) => sum + row.interest, 0);
    expect(result.totalInterest).toBeCloseTo(rentalInterest + paidInterest + noncash, 8);
    expect(result.totalPayment).toBe(32200 + settlement + separateInterest);
    expect(impacts[2].cash).toBe(settlement + separateInterest + 120);
    expect(impacts[2].lines.filter(line => line.account.startsWith("Interest expense")).reduce((sum, line) => sum + line.debit, 0))
      .toBeCloseTo(treatment === "included_in_principal" ? accrual : separateInterest, 2);
    expect(result.schedule.filter(row => row.date.toISOString().startsWith("2026-07-01") && row.payment > 0 && row.rowType !== "lease_buyout"))
      .toHaveLength(1);
    balance = 36000;
    for (const row of result.schedule) {
      if (row.openingBalance != null) expect(row.openingBalance).toBeCloseTo(balance, 8);
      balance += (row.liabilityAdjustment ?? 0) - row.principal;
      expect(row.balance).toBeCloseTo(balance, 8);
    }
    expect(balance).toBeCloseTo(0, 8);
    const journals = structuredClone(impacts);
    leaseChangedAssetSchedule(input, impacts, 2, 31);
    expect(impacts).toEqual(journals);
    expect(calculate(JSON.parse(JSON.stringify(changes)), JSON.parse(JSON.stringify(input)))).toEqual(result);
    expect(JSON.stringify({ input, changes })).toBe(evidence);
  });
  it.each([
    [true, "separate"], [true, "included_in_principal"],
    [false, "separate"], [false, "included_in_principal"],
  ] as const)("reconciles fractional February amendments (leap day: %s, settlement: %s)", (leapDay, treatment) => {
    const expected = shortMonthOracle(leapDay);
    const firstDate = leapDay ? "2024-02-29" : "2024-02-15";
    const policy: AssetPolicyAdoption = { version: 1, effectiveYearEnd: "2024-03-31", inServiceDate: "2024-01-01",
      method: "straight_line", usefulLifeYears: 3, decliningRate: null, salvage: 0,
      convention: "months_including_in_service", cost: 36000, landCost: 0, assetKey: "february-chain",
      sourceReference: "Asset register", rationale: "Supported life", adoptedAt: "2024-03-31", adoptedBy: "Reviewer" };
    const policies = [policy, ...[4, 5, 8].map((life, i) => ({ ...policy, version: i + 2,
      effectiveYearEnd: `${2025 + i}-03-31`, adoptedAt: `${2025 + i}-03-31`, usefulLifeYears: life }))];
    const flows = (dates: string[], amount: number) => dates.map(date => ({ date, amount, sourceReference: "Executed schedule" }));
    const changes: LeaseChange[] = [
      { ...amendment, id: "feb-first", effectiveDate: firstDate, confirmedAt: firstDate,
        cashFlows: flows(expected.firstDates, 1100), remainingAssetLifeMonths: 36 },
      { ...amendment, id: "feb-second", effectiveDate: "2025-02-15", confirmedAt: "2025-02-15",
        cashFlows: flows(expected.secondDates, 1000), remainingAssetLifeMonths: 30 },
      { ...buyout, id: "feb-final", effectiveDate: "2026-02-15", confirmedAt: "2026-02-15",
        settlementPrincipal: 1, settlementInterestTreatment: treatment, settlementInterest: treatment === "separate" ? 20 : 0 },
    ];
    const input = { ...loan, principal: 36000, assetCost: 36000, interestRate: 6, startDate: leapDay ? "2024-01-28" : "2024-01-31",
      firstPaymentDate: leapDay ? "2024-02-28" : "2024-02-29",
      amortizationYears: 3, termYears: 3, transferOfOwnership: true, fiscalYearEnd: "2027-03-31", assetPolicyAdoptions: policies };
    const evidence = JSON.stringify({ input, changes });
    // Each adoption falls between successive events; the last is after settlement.
    const stages = changes.map((_, i) => calculate(changes.slice(0, i + 1), {
      ...input, fiscalYearEnd: `${2024 + i}-03-31`, assetPolicyAdoptions: policies.slice(0, i + 1),
    }));
    const result = calculate(changes, input), impacts = result.leaseChangeImpacts;
    expect(expected.settlementAccrual).toBeGreaterThan(1);
    const included = treatment === "included_in_principal" ? 1 : 0;
    const paidInterest = included + (treatment === "separate" ? 20 : 0);
    const noncash = expected.firstAccrual + expected.secondAccrual
      + (treatment === "included_in_principal" ? expected.settlementAccrual - included : 0);
    for (const [i, before, after, accrual] of [
      [0, expected.firstBefore, expected.firstPv, expected.firstAccrual],
      [1, expected.secondBefore, expected.secondPv, expected.secondAccrual],
    ]) {
      expect(impacts[i].liabilityBefore).toBeCloseTo(before, 8);
      expect(impacts[i].liabilityAfter).toBeCloseTo(after, 8);
      expect(impacts[i].accruedInterest).toBeCloseTo(accrual, 8);
      expect(impacts[i].assetAdjustment).toBeCloseTo(after - before, 8);
      expect(impacts[i].lines.find(line => line.account === "Interest expense")?.debit).toBeCloseTo(accrual, 2);
    }
    const rentals = result.schedule.filter(row => row.payment > 0 && row.rowType !== "lease_buyout");
    expect(rentals).toHaveLength(expected.rentals.length);
    rentals.forEach((row, i) => {
      expect(row.date.toISOString().slice(0, 10)).toBe(expected.rentals[i].date);
      for (const key of ["payment", "principal", "interest", "balance"] as const)
        expect(row[key]).toBeCloseTo(expected.rentals[i][key], 8);
    });
    expect(impacts[2].liabilityBefore).toBeCloseTo(expected.settlementOpening
      + (treatment === "included_in_principal" ? expected.settlementAccrual : 0), 8);
    expect(impacts[2].accruedInterest).toBeCloseTo(expected.settlementAccrual, 8);
    expect(result.schedule.at(-1)).toMatchObject({ principal: 1 - included, interest: paidInterest, balance: 0 });
    expect(result.schedule.filter(row => row.payment === 0).reduce((sum, row) => sum + row.interest, 0)).toBeCloseTo(noncash, 8);
    expect(result.totalInterest).toBeCloseTo(expected.rentals.reduce((sum, row) => sum + row.interest, 0) + paidInterest + noncash, 8);
    expect(result.totalPayment).toBe(expected.rentals.reduce((sum, row) => sum + row.payment, 0) + 1 + (treatment === "separate" ? 20 : 0));
    let continuity = 36000;
    for (const row of result.schedule) {
      if (row.openingBalance != null) expect(row.openingBalance).toBeCloseTo(continuity, 8);
      continuity += (row.liabilityAdjustment ?? 0) - row.principal;
      expect(row.balance).toBeCloseTo(continuity, 8);
    }
    expect(continuity).toBeCloseTo(0, 8);
    impacts.forEach((impact, i) => {
      expect(impact).toEqual(stages[i].leaseChangeImpacts[i]);
      expect(impact.lines.reduce((sum, line) => sum + line.debit - line.credit, 0)).toBeCloseTo(0, 8);
      if (i > 0) {
        expect(stages[i].leaseChangeImpacts.slice(0, i)).toEqual(stages[i - 1].leaseChangeImpacts);
        const cutoff = new Date(`${changes[i].effectiveDate}T00:00:00`);
        expect(stages[i].schedule.filter(row => row.date < cutoff)).toEqual(stages[i - 1].schedule.filter(row => row.date < cutoff));
      }
    });
    const journals = structuredClone(impacts);
    leaseChangedAssetSchedule(input, impacts, 2, 31);
    expect(impacts).toEqual(journals);
    expect(calculate(JSON.parse(JSON.stringify(changes)), JSON.parse(JSON.stringify(input)))).toEqual(result);
    expect(JSON.stringify({ input, changes })).toBe(evidence);
  });
  it.each([
    { effectiveDate: "2025-02-30" }, { effectiveDate: "2024-12-01" }, { sourceReference: "" },
    { taxTreatment: "unresolved" }, { fees: -1 }, { settlementPrincipal: Infinity },
    { issues: ["No executed settlement evidence"], resolvedIssues: [] },
    { remainingAssetLifeMonths: 0 }, { settlementInterestTreatment: undefined },
  ])("rejects invalid or unsupported settlement evidence %j", patch => {
    expect(() => calculate([{ ...buyout, ...patch } as LeaseChange])).toThrow();
  });
  it("requires complete amendment cash flows and blocks out-of-order or post-buyout events", () => {
    expect(() => calculate([{ ...amendment, cashFlows: [] }])).toThrow();
    expect(() => calculate([buyout, { ...amendment, effectiveDate: "2025-08-01" }])).toThrow(/buyout/);
    expect(() => calculate([amendment, { ...amendment, effectiveDate: "2025-06-01" }])).toThrow(/chronological/);
  });
  it("keeps every proposed journal balanced", () => {
    for (const c of [amendment, buyout, { ...buyout, ownership: "returned" as const }]) {
      const lines = calculate([c]).leaseChangeImpacts[0].lines;
      expect(lines.reduce((s, l) => s + l.debit - l.credit, 0)).toBeCloseTo(0, 6);
    }
  });
});
