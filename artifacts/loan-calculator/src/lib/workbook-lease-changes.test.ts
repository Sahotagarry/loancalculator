import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { addMonths, format } from "date-fns";
import type { AssetPolicyAdoption, LeaseChange } from "@workspace/amortization";
import { buildFileWorkbook } from "./file-report-workbook";
import { buildAgreementWorkbook } from "./agreement-workbook";
import { capitalLeaseAssetRows, buildAssetDepreciationSchedule, buildFileSummary, buildLoanSummary, calculateBookedSchedule, capitalLeaseChangeImpacts, effectiveLeaseBuyout } from "./aspe-utils";
import { buildLoanWorkpaper, excelNumbers, type WorkpaperLoanInput } from "./workpaper-export";
import { getFyEndParts, getFiscalYear } from "./fiscal";
import { annualAmounts, workpaperAssetNbv } from "./workbook-annual-support";
import { aggregateAssetNbv, assetSupport, withAssetComparative } from "./asset-support";

const original = {
  id: "changed-capital", name: "Changed capital lease", principal: 36000, downPayment: 0, interestRate: 0,
  isCapitalLease: true, startDate: "2024-01-01", termYears: 3, amortizationYears: 3,
  paymentFrequency: "monthly", paymentOverride: 1000, assetCost: 12000, assetUsefulLife: 3,
  transferOfOwnership: true,
} satisfies WorkpaperLoanInput;
const buyout: LeaseChange = {
  id: "confirmed-buyout", kind: "buyout", effectiveDate: "2025-07-01", sameDayPayment: "replace",
  sourceReference: "Executed settlement, page 1", rationale: "Final liability settlement; ownership acquired.",
  cashFlows: [], settlementPrincipal: 17500, settlementInterest: 0, settlementInterestTreatment: "separate",
  fees: 80, feeTreatment: "asset", tax: 40, taxTreatment: "nonrecoverable", ownership: "owned",
  remainingAssetLifeMonths: 24, issues: [], resolvedIssues: [], confirmedAt: "2025-07-01T12:00:00Z",
  confirmedBy: "Reviewer", revisionId: "original-revision",
};
const amendment: LeaseChange = {
  ...buyout, id: "confirmed-amendment", kind: "amendment", settlementPrincipal: 0,
  fees: 0, tax: 0, feeTreatment: "expense", taxTreatment: "excluded", ownership: "unchanged",
  remainingAssetLifeMonths: 30, rationale: "Continuing lease extension with supported revised economic life.",
  cashFlows: Array.from({ length: 24 }, (_, i) => ({ date: format(addMonths(new Date(2025, 6, 1), i), "yyyy-MM-dd"),
    amount: 800, sourceReference: "Executed amendment, payment schedule" })),
};
const returned: LeaseChange = { ...buyout, ownership: "returned", feeTreatment: "expense" };

// Hand-counted calendar anniversaries on each amendment's fixed date axis;
// accrual uses differences on that same axis, not re-anchored month gaps.
// Feb 29 -> Mar 31 is 1 + 2/31; Feb 28 -> Mar 31 is 1 + 3/31.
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

describe("fully paid off-cycle amendment exports", () => {
  it("serializes a nil closing liability after every documented rental is paid", async () => {
    const dates = ["2024-03-31", "2024-04-30", "2024-05-31", "2024-06-30", "2024-07-31",
      "2024-08-31", "2024-09-30", "2024-10-31", "2024-11-30", "2024-12-31",
      "2025-01-31", "2025-02-28", "2025-03-31"];
    const change = { ...amendment, effectiveDate: "2024-02-15",
      cashFlows: dates.map(date => ({ date, amount: 1100, sourceReference: "Executed schedule" })) };
    const lease = { ...original, interestRate: 6, assetCost: 36000, startDate: "2024-01-31",
      firstPaymentDate: "2024-02-29", leaseChanges: [change] };
    const end = "2025-03-31";
    const schedule = calculateBookedSchedule(lease).schedule;
    expect(schedule.at(-1)!.balance).toBe(0);
    expect(schedule.filter(row => row.date >= new Date(2024, 1, 15) && row.payment > 0).map(row => row.payment))
      .toEqual(dates.map(() => 1100));
    const book = buildFileWorkbook({ clientName: "Complete amended rentals", fiscalYearEnd: end, loans: [lease] }, true)!;
    const serialized = XLSX.read(await book.xlsx.writeBuffer(), { type: "buffer", cellFormula: true });
    expect(serialized.Sheets["Lead Sheet"].E6.v).toBe(0);
    expect(serialized.Sheets["Lead Sheet"].F6.v).toBe(0);
    expect(serialized.Sheets["Lead Sheet"].G6.v).toBe(0);
  });
});

function expectedNbv(lease: WorkpaperLoanInput, end: string): number {
  const { month, day } = getFyEndParts(end), year = getFiscalYear(new Date(`${end}T00:00:00`), month, day);
  const changes = lease.leaseChanges?.filter(c => c.effectiveDate <= end);
  const rows = changes?.length
    ? capitalLeaseAssetRows({ ...lease, startDate: lease.startDate!, leaseChanges: changes }, month, day)
    : buildAssetDepreciationSchedule(12000, original.startDate, "straight_line", 3, 0, 0, month, day);
  return rows.filter(r => r.fiscalYear <= year).at(-1)?.closingNbv ?? 0;
}

describe("changed lease NBV reconciles through serialized supporting workbooks", () => {
  it.each([
    ["returned buyout", returned, "2025-12-31"],
    ["owned buyout with revised life and capitalized costs", buyout, "2025-12-31"],
    ["amendment with asset adjustment and revised life", amendment, "2025-12-31"],
    ["pre-effective-date buyout comparative", returned, "2025-06-30"],
    ["pre-effective-date owned buyout comparative", buyout, "2025-06-30"],
    ["owned buyout on the reporting date", buyout, "2025-07-01"],
    ["owned buyout already effective in the prior year", buyout, "2026-12-31"],
    ["pre-effective-date amendment comparative", amendment, "2025-06-30"],
  ] as const)("%s", async (_name, change, end) => {
    const lease = { ...original, leaseChanges: [change] };
    const ordinaryCurrent = expectedNbv(lease, end);
    const current = effectiveLeaseBuyout(lease, end) ? 0 : ordinaryCurrent;
    const priorEnd = `${Number(end.slice(0, 4)) - 1}${end.slice(4)}`;
    const prior = effectiveLeaseBuyout(lease, priorEnd) ? 0 : expectedNbv(lease, priorEnd);
    const screen = assetSupport(lease, end);
    expect(screen.nbv).toBeCloseTo(ordinaryCurrent, 8);
    expect(screen.reportingNbv).toBeCloseTo(current, 8);
    expect(screen.priorReportingNbv).toBeCloseTo(prior, 8);
    const workbook = buildFileWorkbook({ clientName: "Lease-change reconciliation", fiscalYearEnd: end, loans: [lease] }, true)!;
    const book = XLSX.read(await workbook.xlsx.writeBuffer(), { type: "buffer", cellFormula: true });
    const annual = book.Sheets["Annual Summary"], lead = book.Sheets["Lead Sheet"];
    expect(annual.F6.v).toBeCloseTo(current, 8);
    expect(annual.J6.v).toBeCloseTo(prior, 8);
    expect(lead.M6.v).toBeCloseTo(current, 8);
    expect(annual.F6.f).toContain("Detail");
    expect(lead.M6.f).toContain("Detail");
    if (effectiveLeaseBuyout(lease, end)) {
      // Excluded assets need no asset identity to produce a supported zero total.
      expect(annual.F7.v).toBe(0);
      expect(lead.M7.v).toBe(0);
      const amounts = annualAmounts(lease, end);
      for (const [address, value] of [["G6", amounts.principal], ["H6", amounts.interest], ["I6", amounts.total]] as const) {
        expect(annual[address].v).toBeCloseTo(value!, 8);
        expect(annual[address].f).toContain("Detail");
      }
      if (change.effectiveDate > priorEnd) expect(amounts.total).toBeGreaterThan(0);
      else expect(amounts.total).toBe(0);
    }
    expect(workpaperAssetNbv(lease, end)).toBeCloseTo(current, 8);
    const detailName = book.SheetNames.find(name => name.startsWith("01 Detail"))!;
    const detail = XLSX.utils.sheet_to_json<Array<string | number>>(book.Sheets[detailName], { header: 1 });
    expect(detail.find(r => r[0] === "Current — asset NBV")?.[1]).toBeCloseTo(current, 8);
    expect(detail.find(r => r[0] === "Prior — asset NBV")?.[1]).toBeCloseTo(prior, 8);
    if (change.effectiveDate <= end) {
      const workpaper = buildLoanWorkpaper(lease, { clientName: "Lease-change reconciliation", fiscalYearEnd: end }, null, excelNumbers)!;
      const support = workpaper.sections.find(s => s.title === "Prospective Leased / Owned Asset Depreciation")!;
      const { month, day } = getFyEndParts(end);
      const year = getFiscalYear(new Date(`${end}T00:00:00`), month, day);
      const displayedNbv = support.rows.find(r => r[0] === year)?.[5];
      expect(Number(String(displayedNbv).replace(/[$,]/g, ""))).toBeCloseTo(ordinaryCurrent, 8);
      const asset = workpaper.sections.find(s => s.title === "Asset Cost, Depreciation and NBV Support")!;
      expect(asset.rows.find(r => r[0] === "Current-year leased NBV")?.[1]).toBeCloseTo(current, 8);
      expect(asset.rows.find(r => r[0] === "Current-year NBV")?.[1]).toBeCloseTo(ordinaryCurrent, 8);
      const agreement = XLSX.read(await buildAgreementWorkbook(workpaper).xlsx.writeBuffer(), { type: "buffer" });
      const assetSheet = agreement.Sheets["Asset Cost, Depreciation and NBV Support".slice(0, 31)];
      const saved = XLSX.utils.sheet_to_json<Array<string | number>>(assetSheet, { header: 1 });
      expect(saved.find(r => r[0] === "Current-year leased NBV")?.[1]).toBeCloseTo(current, 8);
      expect(saved.find(r => r[0] === "Prior-year leased NBV")?.[1]).toBeCloseTo(prior, 8);
      expect(saved.find(r => r[0] === "Current-year NBV")?.[1]).toBeCloseTo(ordinaryCurrent, 8);
    } else {
      expect(current).toBeCloseTo(expectedNbv(original, end), 8);
    }
  });
  it.each([
    ["separate", buyout.settlementPrincipal],
    ["included_in_principal", buyout.settlementPrincipal],
    ["included_in_principal", 10],
  ] as const)("exports paid principal and interest for %s settlement interest with %s settlement", async (treatment, settlementPrincipal) => {
    const change = { ...buyout, effectiveDate: "2025-07-15", settlementPrincipal, settlementInterestTreatment: treatment,
      settlementInterest: treatment === "separate" ? 20 : 0 };
    const lease = { ...original, interestRate: 6, fiscalYearEnd: "2025-12-31", leaseChanges: [change] };
    const schedule = calculateBookedSchedule(lease).schedule, cash = schedule.at(-1)!;
    const impact = capitalLeaseChangeImpacts(lease)[0];
    const included = treatment === "included_in_principal" ? Math.min(settlementPrincipal, impact.accruedInterest) : 0;
    expect(cash.principal).toBeCloseTo(change.settlementPrincipal - included);
    expect(cash.interest).toBeCloseTo(change.settlementInterest + included);
    const history = schedule.slice(0, -2).filter(r => r.date.getFullYear() === 2025);
    const principal = history.reduce((s, r) => s + r.principal, 0) + cash.principal;
    const interest = history.reduce((s, r) => s + r.interest, 0) + cash.interest;
    const amounts = annualAmounts(lease, "2025-12-31");
    expect(amounts.principal).toBeCloseTo(principal);
    expect(amounts.interest).toBeCloseTo(interest);
    expect(amounts.total).toBeCloseTo(principal + interest);
    const summary = buildFileSummary([lease], "2025-12-31");
    expect(summary.totalCapitalLeasePrincipalRepaid).toBeCloseTo(principal);
    expect(summary.totalInterestPaid).toBeCloseTo(interest);
    expect(summary.totalInterestExpense).toBeCloseTo(interest +
      (treatment === "included_in_principal" ? impact.accruedInterest - included : 0));
    expect(summary.capitalLeases[0].description).toContain(`Actual settlement principal $${cash.principal.toFixed(2)}, interest $${cash.interest.toFixed(2)}`);
    const workbook = buildFileWorkbook({ clientName: "Settlement support", fiscalYearEnd: "2025-12-31", loans: [lease] }, true)!;
    const book = XLSX.read(await workbook.xlsx.writeBuffer(), { type: "buffer", cellFormula: true });
    const annual = book.Sheets["Annual Summary"];
    expect(annual.G6.v).toBeCloseTo(principal);
    expect(annual.H6.v).toBeCloseTo(interest);
    expect(annual.I6.v).toBeCloseTo(principal + interest);
    const ws = book.Sheets[book.SheetNames.find(n => n.startsWith("01 Schedule"))!];
    const r = 5 + schedule.length;
    expect(ws[`D${r}`].v).toBeCloseTo(cash.principal);
    expect(ws[`E${r}`].v).toBeCloseTo(cash.interest);
    expect(ws[`G${r}`]).toMatchObject({ f: `MAX(0,MIN(C${r},D${r}))` });
    expect(ws[`G${r}`].v).toBeCloseTo(cash.principal);
    expect(ws[`H${r}`].v).toBeCloseTo(cash.interest);
    expect(ws[`G${r - 1}`].v).toBe(0);
    expect(ws[`H${r - 1}`].v).toBe(0);
  });
  it("keeps historical journals unchanged while isolating a later policy reassessment", () => {
    const policy: AssetPolicyAdoption = { version: 1, effectiveYearEnd: "2024-12-31", inServiceDate: original.startDate,
      method: "straight_line", usefulLifeYears: 3, decliningRate: null, salvage: 0,
      convention: "months_including_in_service", cost: 12000, landCost: 0, assetKey: "asset",
      sourceReference: "Depreciation assessment", rationale: "Supported useful life", adoptedAt: "2024-12-31", adoptedBy: "Reviewer" };
    const historical = { ...original, fiscalYearEnd: "2025-12-31", leaseChanges: [buyout], assetPolicyAdoptions: [policy] };
    const later = { ...historical, fiscalYearEnd: "2026-12-31", assetPolicyAdoptions: [policy,
      { ...policy, version: 2, effectiveYearEnd: "2026-12-31", usefulLifeYears: 5 }] };
    expect(capitalLeaseChangeImpacts(later)).toEqual(capitalLeaseChangeImpacts(historical));
    const workpaper = (lease: WorkpaperLoanInput, end: string) => buildLoanWorkpaper(lease, { clientName: "Client", fiscalYearEnd: end }, excelNumbers)!;
    const journal = (lease: WorkpaperLoanInput, end: string) => workpaper(lease, end).sections.find(s => s.title === "Lease Change Journal Entries — 2025-07-01");
    expect(journal(later, "2026-12-31")).toEqual(journal(historical, "2025-12-31"));
    expect(assetSupport(later, "2025-12-31")).toEqual(assetSupport(historical, "2025-12-31"));
    const current = assetSupport(later, "2026-12-31");
    expect(current.policyAdjustment).not.toBe(0);
    expect(current.policyAdjustment).toBeCloseTo(current.nbv! - assetSupport(historical, "2026-12-31").nbv!);
    expect(later.leaseChanges).toEqual(historical.leaseChanges);
    expect(capitalLeaseChangeImpacts(JSON.parse(JSON.stringify(later)))).toEqual(capitalLeaseChangeImpacts(later));
  });
  it("keeps legacy NBV outputs unchanged and shows genuine zero after return", () => {
    expect(workpaperAssetNbv(original, "2025-12-31")).toBeCloseTo(4000);
    expect(workpaperAssetNbv({ ...original, leaseChanges: [returned] }, "2025-12-31")).toBe(0);
    expect(workpaperAssetNbv({ ...original, leaseChanges: [buyout] }, "2025-12-31")).toBe(0);
    expect(assetSupport({ ...original, leaseChanges: [buyout] }, "2025-12-31").nbv).toBeCloseTo(4590);
    expect(workpaperAssetNbv({ ...original, leaseChanges: [amendment] }, "2025-12-31")).toBeCloseTo(5760);
  });
  it.each(["owned", "returned"] as const)("serializes stable successive journals and separate March year-end reassessments after a %s buyout", async ownership => {
    const policy: AssetPolicyAdoption = { version: 1, effectiveYearEnd: "2024-03-31", inServiceDate: original.startDate,
      method: "straight_line", usefulLifeYears: 3, decliningRate: null, salvage: 0,
      convention: "months_including_in_service", cost: 12000, landCost: 0, assetKey: "successive-asset",
      sourceReference: "Asset register and useful-life assessment", rationale: "Supported life",
      adoptedAt: "2024-03-31", adoptedBy: "Reviewer" };
    const policies = [policy, ...[4, 5, 8].map((life, i) => ({ ...policy, version: i + 2,
      effectiveYearEnd: `${2025 + i}-03-31`, usefulLifeYears: life, adoptedAt: `${2025 + i}-03-31` }))];
    const flows = (start: string, length: number, amount: number) => Array.from({ length }, (_, i) => ({
      date: format(addMonths(new Date(`${start}T00:00:00`), i), "yyyy-MM-dd"), amount, sourceReference: "Executed payment schedule",
    }));
    const changes: LeaseChange[] = [
      { ...amendment, id: "first", effectiveDate: "2024-07-01", confirmedAt: "2024-07-01",
        cashFlows: flows("2024-07-01", 30, 1100), remainingAssetLifeMonths: 36 },
      { ...amendment, id: "second", effectiveDate: "2025-07-01", confirmedAt: "2025-07-01",
        cashFlows: flows("2025-07-01", 18, 1000), remainingAssetLifeMonths: 30 },
      { ...buyout, id: "final", effectiveDate: "2026-07-01", confirmedAt: "2026-07-01",
        ownership, settlementPrincipal: 5500, feeTreatment: ownership === "owned" ? "asset" : "expense",
        taxTreatment: ownership === "owned" ? "nonrecoverable" : "recoverable" },
    ];
    const stages = changes.map((_, i) => ({ ...original, fiscalYearEnd: `${2025 + i}-03-31`,
      leaseChanges: changes.slice(0, i + 1), assetPolicyAdoptions: policies.slice(0, i + 1) }));
    const historical = stages[2], later = { ...historical, assetPolicyAdoptions: policies };
    const evidence = JSON.stringify(later);
    const workpaper = (lease: WorkpaperLoanInput) => buildLoanWorkpaper(lease,
      { clientName: "Successive changes", fiscalYearEnd: lease.fiscalYearEnd! }, null, excelNumbers)!;
    const papers = stages.map(workpaper), current = workpaper(later);
    const journal = (date: string) => `Lease Change Journal Entries — ${date}`;
    const sections = current.sections.filter(s => s.title.startsWith("Lease Change Journal Entries"));
    expect(sections).toHaveLength(3);
    for (const [i, change] of changes.entries()) {
      const section = sections[i];
      expect(section.title).toBe(journal(change.effectiveDate));
      expect(section).toEqual(papers[i].sections.find(s => s.title === section.title));
      expect(section).toEqual(papers[2].sections.find(s => s.title === section.title));
      expect(section.rows.reduce((s, r) => s + Number(r[1]) - Number(r[2]), 0)).toBeCloseTo(0, 8);
    }
    const impacts = capitalLeaseChangeImpacts(later);
    expect(impacts.map(i => i.assetBefore)).toEqual([
      expect.closeTo(10000, 8), expect.closeTo(9000, 8), expect.closeTo(4440, 8),
    ]);
    expect(impacts).toEqual(capitalLeaseChangeImpacts(historical));
    for (const [i, stage] of stages.slice(0, 2).entries()) {
      const eventDate = changes[i].effectiveDate;
      expect(assetSupport(later, eventDate)).toEqual(assetSupport(stage, eventDate));
    }
    const support = assetSupport(later, later.fiscalYearEnd);
    expect(support.nbv).toBeCloseTo(ownership === "owned" ? 2962.5 : 0);
    expect(support.policyAdjustment).toBeCloseTo(ownership === "owned" ? 112.5 : 0);
    expect(support.policyAdjustment).toBeCloseTo(support.nbv! - assetSupport(historical, later.fiscalYearEnd).nbv!);
    const supportSection = current.sections.find(s => s.title === "Asset Cost, Depreciation and NBV Support")!;
    expect(supportSection.rows.find(r => r[0] === "Reassessment effect on current-year NBV")?.[1]).toBeCloseTo(support.policyAdjustment!, 8);
    const prospective = current.sections.find(s => s.title === "Prospective Leased / Owned Asset Depreciation")!;
    for (const row of prospective.rows) {
      expect(Number(row[1]) + Number(row[2]) - Number(row[3]) - Number(row[4])).toBeCloseTo(Number(row[5]), 8);
    }
    // March year-end includes April–June rentals plus the July settlement, not calendar-year rentals.
    const amounts = annualAmounts(later, later.fiscalYearEnd);
    expect(amounts).toMatchObject({ principal: 8500, interest: 0, total: 8500 });
    const schedule = calculateBookedSchedule(later).schedule;
    expect(schedule.reduce((s, r) => s + (r.liabilityAdjustment ?? 0) - r.principal, 36000)).toBeCloseTo(0, 8);
    expect(schedule.reduce((s, r) => s + (r.liabilityAdjustment ?? 0), 0)).toBe(700);
    expect(schedule.reduce((s, r) => s + r.payment, 0)).toBe(36700);
    expect(impacts[2].cash).toBe(5620); // Fees/tax are journal cash, not principal repayments.
    const currentYearRows = schedule.filter(r => r.date > new Date("2026-03-31T00:00:00") && r.date <= new Date("2027-03-31T00:00:00"));
    expect(currentYearRows[0].openingBalance).toBe(9000);
    expect(currentYearRows.reduce((s, r) => s + (r.liabilityAdjustment ?? 0), 0)).toBe(-500);
    expect(9000 - 500 - amounts.principal!).toBe(0);
    const agreement = XLSX.read(await buildAgreementWorkbook(current).xlsx.writeBuffer(), { type: "buffer" });
    // Journal sheet titles exceed Excel's limit; locate by the full section heading, not truncated names.
    for (const section of sections) {
      const rows = agreement.SheetNames.map(name => XLSX.utils.sheet_to_json<Array<string | number>>(agreement.Sheets[name], { header: 1 }))
        .find(rows => rows.some(r => r.some(cell => typeof cell === "string" && cell.endsWith(` — ${section.title}`))));
      expect(rows, section.title).toBeDefined();
      expect(rows!.filter(r => typeof r[1] === "number" && typeof r[2] === "number")).toEqual(section.rows);
    }
    const savedSupport = XLSX.utils.sheet_to_json<Array<string | number>>(
      agreement.Sheets["Asset Cost, Depreciation and NBV Support".slice(0, 31)], { header: 1 });
    expect(savedSupport.find(r => r[0] === "Reassessment effect on current-year NBV")?.[1]).toBeCloseTo(support.policyAdjustment!, 8);
    expect(savedSupport.find(r => r[0] === "Current-year NBV")?.[1]).toBeCloseTo(support.nbv!, 8);
    const file = buildFileWorkbook({ clientName: "Successive changes", fiscalYearEnd: later.fiscalYearEnd, loans: [later] }, true)!;
    const saved = XLSX.read(await file.xlsx.writeBuffer(), { type: "buffer", cellFormula: true });
    expect(saved.Sheets["Annual Summary"].G6.v).toBe(8500);
    expect(saved.Sheets["Annual Summary"].H6.v).toBe(0);
    expect(saved.Sheets["Annual Summary"].I6.v).toBe(8500);
    expect(saved.Sheets["Annual Summary"].G6.f).toContain("Detail");
    expect(capitalLeaseChangeImpacts(JSON.parse(JSON.stringify(later)))).toEqual(impacts);
    expect(JSON.stringify(later)).toBe(evidence);
  });
  it.each([
    ["mid-month separate", "2026-07-15", "separate", 5500, 20],
    ["mid-month all-in", "2026-07-15", "included_in_principal", 5500, 0],
    ["mid-month below accrual", "2026-07-15", "included_in_principal", 10, 0],
    ["separately paid same-day rental", "2026-07-01", "separate", 5500, 0],
  ] as const)("serializes independent cash support after positive-rate amendments: %s", async (_label, date, treatment, settlement, separateInterest) => {
    const policy: AssetPolicyAdoption = { version: 1, effectiveYearEnd: "2024-03-31", inServiceDate: original.startDate,
      method: "straight_line", usefulLifeYears: 3, decliningRate: null, salvage: 0,
      convention: "months_including_in_service", cost: 12000, landCost: 0, assetKey: "interest-chain",
      sourceReference: "Asset register", rationale: "Supported useful life", adoptedAt: "2024-03-31", adoptedBy: "Reviewer" };
    const policies = [policy, ...[4, 5, 8].map((life, i) => ({ ...policy, version: i + 2,
      effectiveYearEnd: `${2025 + i}-03-31`, adoptedAt: `${2025 + i}-03-31`, usefulLifeYears: life }))];
    const flows = (start: string, count: number, amount: number) => Array.from({ length: count }, (_, i) => ({
      date: format(addMonths(new Date(`${start}T00:00:00`), i), "yyyy-MM-dd"), amount, sourceReference: "Executed schedule",
    }));
    const changes: LeaseChange[] = [
      { ...amendment, id: "first", effectiveDate: "2024-07-01", cashFlows: flows("2024-07-01", 30, 1100), remainingAssetLifeMonths: 36 },
      { ...amendment, id: "second", effectiveDate: "2025-07-01", cashFlows: flows("2025-07-01", 18, 1000), remainingAssetLifeMonths: 30 },
      { ...buyout, id: "final", effectiveDate: date, sameDayPayment: "after", settlementPrincipal: settlement,
        settlementInterestTreatment: treatment, settlementInterest: separateInterest },
    ];
    const stages = changes.map((_, i) => ({ ...original, interestRate: 6, fiscalYearEnd: `${2025 + i}-03-31`,
      leaseChanges: changes.slice(0, i + 1), assetPolicyAdoptions: policies.slice(0, i + 1) }));
    const later = { ...stages[2], assetPolicyAdoptions: policies };
    const evidence = JSON.stringify(later);
    // Independently value the second amendment, then run its 13 rentals (July 2025–July 2026).
    // March year-end cash support contains only April–July's four rentals and the settlement.
    const rate = 0.005;
    let balance = 1000 * (1 - (1 + rate) ** -18) / rate * (1 + rate);
    let annualRentalInterest = 0;
    const expectedYearRentals: Array<{ principal: number; interest: number; balance: number }> = [];
    for (let i = 0; i < 13; i++) {
      const interest = i === 0 ? 0 : balance * rate;
      balance -= 1000 - interest;
      if (i >= 9) {
        annualRentalInterest += interest;
        expectedYearRentals.push({ principal: 1000 - interest, interest, balance });
      }
    }
    const accrual = balance * ((1 + rate) ** (date.endsWith("15") ? 14 / 31 : 0) - 1);
    const included = treatment === "included_in_principal" ? Math.min(settlement, accrual) : 0;
    const noncash = treatment === "included_in_principal" ? accrual - included : 0;
    const principal = 4000 - annualRentalInterest + settlement - included;
    const interest = annualRentalInterest + separateInterest + included;
    if (settlement === 10) {
      expect(accrual).toBeGreaterThan(settlement);
      expect(noncash).toBeGreaterThan(0);
    }
    const schedule = calculateBookedSchedule(later).schedule, impacts = capitalLeaseChangeImpacts(later);
    const annualRows = schedule.filter(row => row.date > new Date("2026-03-31T00:00:00") && row.payment > 0 && row.rowType !== "lease_buyout");
    expect(annualRows).toHaveLength(4);
    annualRows.forEach((row, i) => {
      expect(row.principal).toBeCloseTo(expectedYearRentals[i].principal, 8);
      expect(row.interest).toBeCloseTo(expectedYearRentals[i].interest, 8);
      expect(row.balance).toBeCloseTo(expectedYearRentals[i].balance, 8);
    });
    expect(impacts[2].accruedInterest).toBeCloseTo(accrual, 8);
    expect(schedule.at(-1)?.principal).toBeCloseTo(settlement - included, 8);
    expect(schedule.at(-1)?.interest).toBeCloseTo(separateInterest + included, 8);
    expect(annualAmounts(later, later.fiscalYearEnd)).toMatchObject({
      principal: expect.closeTo(principal, 8), interest: expect.closeTo(interest, 8), total: expect.closeTo(4000 + settlement + separateInterest, 8),
    });
    const summary = buildFileSummary([later], later.fiscalYearEnd);
    expect(summary.totalCapitalLeasePrincipalRepaid).toBeCloseTo(principal, 8);
    expect(summary.totalInterestPaid).toBeCloseTo(interest, 8);
    expect(summary.totalInterestExpense).toBeCloseTo(interest + noncash, 8);
    let continuity = 36000;
    for (const row of schedule) {
      if (row.openingBalance != null) expect(row.openingBalance).toBeCloseTo(continuity, 8);
      continuity += (row.liabilityAdjustment ?? 0) - row.principal;
      expect(row.balance).toBeCloseTo(continuity, 8);
    }
    expect(continuity).toBeCloseTo(0, 8);
    // A later adoption must not change any earlier event's journal, including the buyout.
    const workpaper = (lease: WorkpaperLoanInput) => buildLoanWorkpaper(lease,
      { clientName: "Interest chain", fiscalYearEnd: lease.fiscalYearEnd! }, null, excelNumbers)!;
    const papers = stages.map(workpaper), current = workpaper(later);
    const sections = current.sections.filter(section => section.title.startsWith("Lease Change Journal Entries"));
    expect(sections).toHaveLength(3);
    sections.forEach((section, i) => {
      expect(section.title).toBe(`Lease Change Journal Entries — ${changes[i].effectiveDate}`);
      expect(section).toEqual(papers[i].sections.find(s => s.title === section.title));
      expect(section).toEqual(papers[2].sections.find(s => s.title === section.title));
      expect(section.rows.reduce((sum, row) => sum + Number(row[1]) - Number(row[2]), 0)).toBeCloseTo(0, 8);
    });
    const agreement = XLSX.read(await buildAgreementWorkbook(current).xlsx.writeBuffer(), { type: "buffer" });
    const savedSections = agreement.SheetNames.map(name =>
      XLSX.utils.sheet_to_json<Array<string | number>>(agreement.Sheets[name], { header: 1 }));
    for (const section of sections) {
      const rows = savedSections.find(rows => rows.some(row => row.some(cell =>
        typeof cell === "string" && cell.endsWith(` — ${section.title}`))));
      expect(rows, section.title).toBeDefined();
      expect(rows!.filter(row => typeof row[1] === "number" && typeof row[2] === "number")).toEqual(section.rows);
    }
    const file = buildFileWorkbook({ clientName: "Interest chain", fiscalYearEnd: later.fiscalYearEnd, loans: [later] }, true)!;
    const saved = XLSX.read(await file.xlsx.writeBuffer(), { type: "buffer", cellFormula: true });
    const annual = saved.Sheets["Annual Summary"];
    for (const [cell, expected] of [["G6", principal], ["H6", interest], ["I6", 4000 + settlement + separateInterest]] as const) {
      expect(annual[cell].v).toBeCloseTo(expected, 8);
      expect(annual[cell].f).toContain("Detail");
    }
    const detail = saved.Sheets[saved.SheetNames.find(name => name.startsWith("01 Detail"))!];
    const detailRows = XLSX.utils.sheet_to_json<Array<string | number>>(detail, { header: 1 });
    for (const [label, expected] of [["principal paid", principal], ["interest paid", interest], ["total payments", 4000 + settlement + separateInterest]] as const) {
      const index = detailRows.findIndex(row => row[0] === `Current — ${label}`);
      expect(index).toBeGreaterThan(-1);
      expect(detail[`B${index + 1}`].v).toBeCloseTo(expected, 8);
      expect(detail[`B${index + 1}`].f).toBeDefined();
    }
    const savedSchedule = saved.Sheets[saved.SheetNames.find(name => name.startsWith("01 Schedule"))!];
    for (const [i, row] of schedule.entries()) {
      const r = 6 + i, cashPrincipal = row.payment > 0 ? row.principal : 0;
      expect(savedSchedule[`D${r}`].v).toBeCloseTo(row.principal, 8);
      expect(savedSchedule[`E${r}`].v).toBeCloseTo(row.interest, 8);
      expect(savedSchedule[`G${r}`].v).toBeCloseTo(cashPrincipal, 8);
      expect(savedSchedule[`H${r}`].v).toBeCloseTo(row.payment > 0 ? row.interest : 0, 8);
      expect(savedSchedule[`G${r}`].f).toBe(`MAX(0,MIN(C${r},D${r}))`);
      expect(savedSchedule[`H${r}`].f).toBe(`MAX(0,C${r}-G${r})`);
    }
    // Explicit independent checks on the saved cash/accrual split, not just an engine-to-export comparison.
    const last = 5 + schedule.length;
    expect(savedSchedule[`G${last}`].v).toBeCloseTo(settlement - included, 8);
    expect(savedSchedule[`H${last}`].v).toBeCloseTo(separateInterest + included, 8);
    expect(savedSchedule[`E${last - 1}`].v).toBeCloseTo(noncash, 8);
    expect(savedSchedule[`G${last - 1}`].v).toBe(0);
    expect(savedSchedule[`H${last - 1}`].v).toBe(0);
    expect(schedule.filter(row => row.date.toISOString().startsWith("2026-07-01") && row.payment === 1000)).toHaveLength(1);
    expect(impacts[2].cash).toBe(settlement + separateInterest + 120);
    expect(capitalLeaseChangeImpacts(JSON.parse(JSON.stringify(later)))).toEqual(impacts);
    expect(JSON.stringify(later)).toBe(evidence);
  });
  it.each([
    [true, "separate"], [true, "included_in_principal"],
    [false, "separate"], [false, "included_in_principal"],
  ] as const)("serializes fractional February amendment cash and immutable journals (leap day: %s, settlement: %s)", async (leapDay, treatment) => {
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
    const stages = changes.map((_, i) => ({ ...original, assetCost: 36000, interestRate: 6,
      startDate: leapDay ? "2024-01-28" : "2024-01-31", fiscalYearEnd: `${2024 + i}-03-31`,
      firstPaymentDate: leapDay ? "2024-02-28" : "2024-02-29",
      leaseChanges: changes.slice(0, i + 1), assetPolicyAdoptions: policies.slice(0, i + 1) }));
    const later = { ...stages[2], fiscalYearEnd: "2027-03-31", assetPolicyAdoptions: policies };
    const evidence = JSON.stringify(later), impacts = capitalLeaseChangeImpacts(later);
    for (const [i, before, after, accrual] of [
      [0, expected.firstBefore, expected.firstPv, expected.firstAccrual],
      [1, expected.secondBefore, expected.secondPv, expected.secondAccrual],
    ]) {
      expect(impacts[i].liabilityBefore).toBeCloseTo(before, 8);
      expect(impacts[i].liabilityAfter).toBeCloseTo(after, 8);
      expect(impacts[i].accruedInterest).toBeCloseTo(accrual, 8);
    }
    expect(expected.settlementAccrual).toBeGreaterThan(1);
    const included = treatment === "included_in_principal" ? 1 : 0;
    const settlementInterest = included + (treatment === "separate" ? 20 : 0);
    const schedule = calculateBookedSchedule(later).schedule;
    let continuity = 36000;
    for (const row of schedule) {
      if (row.openingBalance != null) expect(row.openingBalance).toBeCloseTo(continuity, 8);
      continuity += (row.liabilityAdjustment ?? 0) - row.principal;
      expect(row.balance).toBeCloseTo(continuity, 8);
    }
    expect(continuity).toBeCloseTo(0, 8);
    // Check every affected March year-end, not only the settlement year.
    // Noncash amendment interest must never become annual principal/interest cash.
    for (const end of ["2024-03-31", "2025-03-31", "2026-03-31", "2027-03-31"]) {
      const start = `${Number(end.slice(0, 4)) - 1}-03-31`;
      const rentals = expected.rentals.filter(row => row.date > start && row.date <= end);
      const settled = "2026-02-15" > start && "2026-02-15" <= end;
      const principal = rentals.reduce((sum, row) => sum + row.principal, 0) + (settled ? 1 - included : 0);
      const interest = rentals.reduce((sum, row) => sum + row.interest, 0) + (settled ? settlementInterest : 0);
      const noncash = (firstDate > start && firstDate <= end ? expected.firstAccrual : 0)
        + ("2025-02-15" > start && "2025-02-15" <= end ? expected.secondAccrual : 0)
        + (settled && treatment === "included_in_principal" ? expected.settlementAccrual - included : 0);
      expect(annualAmounts(later, end)).toMatchObject({
        principal: expect.closeTo(principal, 8), interest: expect.closeTo(interest, 8), total: expect.closeTo(principal + interest, 8),
      });
      const summary = buildFileSummary([later], end);
      expect(summary.totalCapitalLeasePrincipalRepaid).toBeCloseTo(principal, 8);
      expect(summary.totalInterestPaid).toBeCloseTo(interest, 8);
      expect(summary.totalInterestExpense).toBeCloseTo(interest + noncash, 8);
      const file = buildFileWorkbook({ clientName: "February amendments", fiscalYearEnd: end, loans: [later] }, true)!;
      const saved = XLSX.read(await file.xlsx.writeBuffer(), { type: "buffer", cellFormula: true });
      const annual = saved.Sheets["Annual Summary"];
      for (const [cell, value] of [["G6", principal], ["H6", interest], ["I6", principal + interest]] as const) {
        expect(annual[cell].v).toBeCloseTo(value, 8);
        expect(annual[cell].f).toContain("Detail");
      }
      const detail = saved.Sheets[saved.SheetNames.find(name => name.startsWith("01 Detail"))!];
      const detailRows = XLSX.utils.sheet_to_json<Array<string | number>>(detail, { header: 1 });
      for (const [label, value] of [["principal paid", principal], ["interest paid", interest], ["total payments", principal + interest]] as const) {
        const index = detailRows.findIndex(row => row[0] === `Current — ${label}`);
        expect(index).toBeGreaterThan(-1);
        expect(detail[`B${index + 1}`].v).toBeCloseTo(value, 8);
        expect(detail[`B${index + 1}`].f).toBeDefined();
      }
      const savedSchedule = saved.Sheets[saved.SheetNames.find(name => name.startsWith("01 Schedule"))!];
      const exportSchedule = calculateBookedSchedule({ ...later,
        leaseChanges: changes.filter(change => change.effectiveDate <= end) }).schedule;
      for (const [i, row] of exportSchedule.entries()) {
        if (row.rowType !== "lease_change") continue;
        const r = i + 6, date = row.date.toISOString().slice(0, 10);
        const accrual = date === firstDate ? expected.firstAccrual : date === "2025-02-15" ? expected.secondAccrual
          : treatment === "included_in_principal" ? expected.settlementAccrual - included : 0;
        expect(savedSchedule[`E${r}`].v).toBeCloseTo(accrual, 8);
        expect(savedSchedule[`G${r}`].v).toBe(0);
        expect(savedSchedule[`H${r}`].v).toBe(0);
        expect(savedSchedule[`G${r}`].f).toBe(`MAX(0,MIN(C${r},D${r}))`);
        expect(savedSchedule[`H${r}`].f).toBe(`MAX(0,C${r}-G${r})`);
      }
    }
    const workpaper = (lease: WorkpaperLoanInput) => buildLoanWorkpaper(lease,
      { clientName: "February amendments", fiscalYearEnd: lease.fiscalYearEnd! }, null, excelNumbers)!;
    const papers = stages.map(workpaper), current = workpaper(later);
    const sections = current.sections.filter(section => section.title.startsWith("Lease Change Journal Entries"));
    expect(sections).toHaveLength(3);
    sections.forEach((section, i) => {
      expect(section.title).toBe(`Lease Change Journal Entries — ${changes[i].effectiveDate}`);
      for (const paper of papers.slice(i)) expect(section).toEqual(paper.sections.find(s => s.title === section.title));
      expect(section.rows.reduce((sum, row) => sum + Number(row[1]) - Number(row[2]), 0)).toBeCloseTo(0, 8);
      expect(impacts[i]).toEqual(capitalLeaseChangeImpacts(stages[i])[i]);
    });
    const agreement = XLSX.read(await buildAgreementWorkbook(current).xlsx.writeBuffer(), { type: "buffer" });
    const savedSections = agreement.SheetNames.map(name =>
      XLSX.utils.sheet_to_json<Array<string | number>>(agreement.Sheets[name], { header: 1 }));
    for (const section of sections) {
      const rows = savedSections.find(rows => rows.some(row => row.some(cell =>
        typeof cell === "string" && cell.endsWith(` — ${section.title}`))));
      expect(rows, section.title).toBeDefined();
      expect(rows!.filter(row => typeof row[1] === "number" && typeof row[2] === "number")).toEqual(section.rows);
    }
    expect(capitalLeaseChangeImpacts(later)).toEqual(impacts);
    expect(capitalLeaseChangeImpacts(JSON.parse(JSON.stringify(later)))).toEqual(impacts);
    expect(JSON.stringify(later)).toBe(evidence);
  });
  it("uses the exact effective date without inferring a buyout from ownership terms, nil debt, or expiry", () => {
    const lease = { ...original, leaseChanges: [buyout] };
    expect(workpaperAssetNbv(lease, "2025-06-30")).toBeGreaterThan(0);
    expect(workpaperAssetNbv(lease, "2025-07-01")).toBe(0);
    expect(effectiveLeaseBuyout({ ...lease, leaseChanges: [{ ...buyout, confirmedAt: undefined }] }, "2025-12-31")).toBeNull();
    const paidOff = { ...original, termYears: 1, amortizationYears: 1, assetUsefulLife: 10 };
    const summary = buildLoanSummary(paidOff, new Date(2025, 11, 31), "2025-12-31")!;
    expect("balanceAtYearEnd" in summary && summary.balanceAtYearEnd).toBe(0);
    expect(workpaperAssetNbv(paidOff, "2025-12-31")).toBeGreaterThan(0);
  });

  it("keeps linked prior-file leased NBV while current owned NBV leaves serialized totals", async () => {
    const policy = {
      version: 1, effectiveYearEnd: "2024-12-31", assetKey: "retained-equipment", cost: 12000, landCost: 0,
      inServiceDate: original.startDate, method: "straight_line" as const, usefulLifeYears: 3, decliningRate: null,
      salvage: 0, convention: "months_including_in_service" as const, sourceReference: "Asset register",
      rationale: "Supported identity and life", adoptedAt: "2024-12-31T12:00:00Z", adoptedBy: "Reviewer",
    };
    const old = { ...original, id: "old", assetPolicyAdoptions: [policy] };
    const current = { ...old, id: "current", rolledFromId: old.id, leaseChanges: [buyout] };
    const priorYear = { fiscalYearEnd: "2024-12-31", loans: [old] };
    const screen = assetSupport(withAssetComparative(current, priorYear), "2025-12-31");
    expect(screen).toMatchObject({ reportingNbv: 0, priorReportingNbv: 8000, leasedNbvEligible: false });
    expect(screen.nbv).toBeCloseTo(4590);
    const wb = buildFileWorkbook({ clientName: "Buyout", fiscalYearEnd: "2025-12-31", loans: [current], priorYear }, true)!;
    const book = XLSX.read(await wb.xlsx.writeBuffer(), { type: "buffer", cellFormula: true });
    expect(book.Sheets["Annual Summary"].F6.v).toBe(0);
    expect(book.Sheets["Annual Summary"].F7.v).toBe(0);
    expect(book.Sheets["Annual Summary"].J6.v).toBe(8000);
    expect(book.Sheets["Annual Summary"].J7.v).toBe(8000);
    expect(book.Sheets["Lead Sheet"].M7.v).toBe(0);
    expect(aggregateAssetNbv([current], "2025-12-31")).toEqual({ value: 0, included: [] });
    const summary = buildLoanSummary(current, new Date(2025, 11, 31), "2025-12-31")!;
    expect(summary.description).toContain("No asset NBV is included in leased-asset reporting from 2025-07-01");
    expect(summary.description).toContain("does not establish a release");
    expect(summary.description).not.toContain("secured by specific equipment");
    const continuing = { ...old, id: "continuing", assetPolicyAdoptions: [{ ...policy, assetKey: "other-equipment" }] };
    const interestBearing = { ...current, interestRate: 5, securityClauses: ["Recorded specific charge"],
      collateralType: "equipment", collateralDepreciableCost: 12000, collateralInServiceDate: original.startDate,
      collateralMethod: "straight_line", collateralUsefulLifeYears: 3 };
    const mixed = buildFileWorkbook({ clientName: "Buyout", fiscalYearEnd: "2025-12-31",
      loans: [interestBearing, continuing], priorYear }, true)!;
    const serialized = XLSX.read(await mixed.xlsx.writeBuffer(), { type: "buffer", cellFormula: true });
    const annual = serialized.Sheets["Annual Summary"], lead = serialized.Sheets["Lead Sheet"];
    expect(annual.F6.v).toBe(0);
    expect(annual.F7.v).toBe(4000);
    expect(annual.F8.v).toBe(4000);
    expect(annual.F8.f).toBe("SUM(F7)");
    expect(lead.M8.v).toBe(4000);
    expect(annual.H6.v).toBeGreaterThan(0);
    expect(annual.I6.v).toBeGreaterThan(0);
    const security = buildLoanSummary(interestBearing, new Date(2025, 11, 31), "2025-12-31")!;
    expect(security.collateralNbv).toBeGreaterThan(0);
    expect(security.description).toContain("Recorded specific charge");
  });
});
