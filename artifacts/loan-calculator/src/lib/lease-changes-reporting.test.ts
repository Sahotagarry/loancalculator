import { describe, expect, it } from "vitest";
import { buildFileSummary, calculateBookedSchedule, capitalLeaseAssetRows, capitalLeaseChangeImpacts, type BookedScheduleInput } from "./aspe-utils";
import { buildFileWorkpapers, buildLoanWorkpaper, type WorkpaperLoanInput } from "./workpaper-export";
import { buildAnnualWorkbook, buildScheduleWorkbook } from "./loan-report-workbook";
import { renderAnnualPdf } from "./loan-print";
import { type LeaseChange } from "@workspace/amortization";

const base = { id: "lease", name: "Lease", isCapitalLease: true, principal: 12000, interestRate: 0,
  downPayment: 0, amortizationYears: 1, termYears: 1, startDate: "2025-01-01", paymentOverride: 1000,
  assetCost: 12000, assetUsefulLife: 3, paymentFrequency: "monthly", fiscalYearEnd: "2025-12-31" } as const;
const change: LeaseChange = { kind: "buyout", effectiveDate: "2025-07-01", sameDayPayment: "replace",
  sourceReference: "Executed buyout statement, page 1", rationale: "Final settlement and title transfer.", cashFlows: [],
  settlementPrincipal: 5500, settlementInterest: 0, settlementInterestTreatment: "separate", fees: 50, feeTreatment: "expense",
  tax: 20, taxTreatment: "recoverable", ownership: "owned", remainingAssetLifeMonths: 24,
  issues: [], resolvedIssues: [], id: "settlement", confirmedAt: "2025-07-01T12:00:00Z", confirmedBy: "Reviewer", revisionId: "original-revision" };
const changed = { ...base, leaseChanges: [change] };

describe("confirmed capital lease changes in reporting", () => {
  it("shows noncash liability adjustments separately from cash in annual exports", () => {
    const annual = [{ label: "2025", opening: 12000, principal: 11500, interest: 80, cashPaid: 11550, liabilityAdjustment: -500, closing: 0 }];
    const ws = buildAnnualWorkbook(annual).worksheets[0];
    expect(ws.getRow(1).values).toContain("Noncash adjustments");
    expect(ws.getRow(1).values).toContain("Cash payments");
    expect(ws.getRow(2).values).toContain(-500);
    expect(ws.getRow(2).values).toContain(11550);
    expect(renderAnnualPdf("Lease", annual).output("arraybuffer").byteLength).toBeGreaterThan(0);
  });
  it("reconciles zero liability, cash repayments and maturity after an early buyout", () => {
    const summary = buildFileSummary([changed], "2025-12-31");
    expect(summary.leaseTotal).toBe(0);
    expect(summary.totalCapitalLeasePrincipalRepaid).toBe(11500);
    expect(summary.capitalLeases[0].yearlyBlended).toEqual([]);
    expect(summary.capitalLeases[0].obligations).toBe(0);
    expect(summary.capitalLeases[0].description).toContain("Actual settlement principal $5500.00");
  });
  it("leaves earlier reports and comparatives numerically unchanged", () => {
    expect(buildFileSummary([changed], "2024-12-31")).toEqual(buildFileSummary([base], "2024-12-31"));
    const before = buildFileSummary([base], "2025-06-30");
    const withFuture = buildFileSummary([changed], "2025-06-30");
    expect(withFuture).toEqual(before);
    expect(calculateBookedSchedule(changed).schedule.filter(r => r.date < new Date("2025-07-01")))
      .toEqual(calculateBookedSchedule(base).schedule.filter(r => r.date < new Date("2025-07-01")));
  });
  it("exports the same schedule and settlement journals individually and consolidated", () => {
    const meta = { clientName: "Client", fiscalYearEnd: "2025-12-31" };
    const single = buildLoanWorkpaper(changed as WorkpaperLoanInput, meta)!;
    const combined = buildFileWorkpapers({ ...meta, loans: [changed] as WorkpaperLoanInput[] })[0];
    expect(single.schedule).toEqual(calculateBookedSchedule(changed).schedule);
    expect(combined.schedule).toEqual(single.schedule);
    expect(combined.sections.find(s => s.title === "Lease Change Journal Entries — 2025-07-01")?.rows)
      .toEqual(single.sections.find(s => s.title === "Lease Change Journal Entries — 2025-07-01")?.rows);
    expect(single.sections.some(s => s.title === "Prospective Leased / Owned Asset Depreciation")).toBe(true);
    const continuity = single.sections.find(s => s.title.startsWith("Continuity"))!;
    expect(continuity.rows.some(r => String(r[0]).includes("noncash"))).toBe(true);
    expect(continuity.notes).toBeUndefined();
  });
  it("retains original terms and dated evidence through annual roll-forward", () => {
    const rolled = { ...changed, id: "rolled", rolledFromId: base.id, fiscalYearEnd: "2026-12-31" };
    expect(calculateBookedSchedule(rolled).schedule).toEqual(calculateBookedSchedule(changed).schedule);
    expect(capitalLeaseChangeImpacts(rolled)).toEqual(capitalLeaseChangeImpacts(changed));
    expect(capitalLeaseAssetRows(rolled, 11, 31)).toEqual(capitalLeaseAssetRows(changed, 11, 31));
    expect(rolled.leaseChanges[0].revisionId).toBe("original-revision");
  });
  it("identifies noncash changes and actual buyouts in Excel schedule exports", async () => {
    const book = buildScheduleWorkbook(calculateBookedSchedule(changed).schedule);
    const bytes = await book.xlsx.writeBuffer();
    expect(bytes.byteLength).toBeGreaterThan(0);
    const values: unknown[] = [];
    book.worksheets[0].eachRow(r => values.push(r.values));
    expect(JSON.stringify(values)).toContain("Noncash lease change");
    expect(JSON.stringify(values)).toContain("Actual lease buyout");
  });
  it("does not mistake an unconfirmed draft for an accounting event", () => {
    const draft = { ...base, leaseChangeDraft: change };
    expect(calculateBookedSchedule(draft as BookedScheduleInput)).toEqual(calculateBookedSchedule(base));
  });
});
