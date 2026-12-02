import { describe, expect, it, vi } from "vitest";
import type { Loan, ReconciliationRowInput, ReconciliationState, AssetPolicyAdoption } from "@workspace/api-client-react";
import { buildReconciliation, defaultReconciliationInput, proposeReconciliationEntries, reconciliationDifference, reconciliationKeyLabel, type ReconciliationSupportRow } from "./reconciliation";
import { leaseOwnershipExplanation } from "./asset-policy-presentation";
import { assetSupport, aggregateAssetNbv, withAssetComparative } from "./asset-support";
import { computeCollateralNbv } from "./aspe-utils";
import { buildLoanWorkpaper, buildFileWorkpapers, renderFileWorkpapersPdf, reconciliationWorkpaperSections, excelNumbers } from "./workpaper-export";
import { PrintReport } from "./print-report";
import { buildReconciliationWorkbook, renderReconciliationPdf, reconciliationForExport } from "./reconciliation-export";
import { buildFileWorkbook } from "./file-report-workbook";
import * as XLSX from "xlsx";

const adoption: AssetPolicyAdoption = { version: 1, expectedVersion: 0, effectiveYearEnd: "2025-09-30", inServiceDate: "2024-07-01", cost: 80000, landCost: 20000,
  method: "straight_line", usefulLifeYears: 8, decliningRate: null, salvage: 0, convention: "half_year",
  assetKey: "Building A", sourceReference: "PPE policy", rationale: "Documented client convention, deliberately adopted", adoptedAt: "2025-10-10", adoptedBy: "Reviewer" };
const loan = { id: "one", fileId: "file", name: "Synthetic financing", counterparty: "Example lender", startDate: "2024-07-01", fiscalYearEnd: "2025-09-30",
  isCapitalLease: false, principal: 60000, downPayment: 10000, interestRate: 5, amortizationYears: 5, termYears: 5, paymentFrequency: "monthly",
  collateralType: "land_and_building", collateralDepreciableCost: 80000, collateralLandCost: 20000, collateralInServiceDate: "2024-07-01",
  collateralMethod: "straight_line", collateralUsefulLifeYears: 10, collateralSalvageValue: 0, assetPolicyAdoptions: [adoption],
} as unknown as Loan;
const row = (metric: string, amount: number): ReconciliationSupportRow => ({ key: `group|${metric}`, group: "group", population: "Loans", lender: "Lender", metric, amount,
  label: metric, support: [{ id: "one", name: "Synthetic" }], issue: null, suggestedTreatment: "balance_reclassification" });
const input = (r: ReconciliationSupportRow, amount: number | null, treatment: ReconciliationRowInput["treatment"] = "balance_reclassification"): ReconciliationRowInput =>
  ({ ...defaultReconciliationInput(r), amount, accountNumber: `Account ${r.metric}`, sourceReference: "Lead sheet", explanation: "Confirmed posting treatment and source", treatment });

describe("NBV and supported population", () => {
  it("preserves prior legacy convention while explicitly adopting the current policy", () => {
    const a = assetSupport(loan, "2025-09-30");
    expect(a.nbv).toBe(85000); // 5,000 half-year + 10,000, land 20,000
    expect(a.priorNbv).toBe(98000); // legacy 3/12 × 8,000, not reassessed prior 95,000
    expect(a.depreciation).toBe(10000);
    expect(a.accumulated).toBe(15000);
    expect(computeCollateralNbv(loan, new Date(2025, 8, 30), 8, 30)).toBe(a.nbv);
    expect(buildLoanWorkpaper(loan, { clientName: "Example", fiscalYearEnd: "2025-09-30" })!.sections.find(s => s.title === "Asset Cost, Depreciation and NBV Support")!.rows).toContainEqual(["Current-year NBV", "$85,000.00"]);
  });
  it("takes prior NBV from explicit comparative lineage, even if current cost changed", () => {
    const current = { ...loan, rolledFromId: "old", collateralDepreciableCost: 120000 };
    const old = { ...loan, id: "old", assetPolicyAdoptions: [], collateralDepreciableCost: 40000 };
    const supported = assetSupport(withAssetComparative(current, { fiscalYearEnd: "2024-09-30", loans: [old] }), "2025-09-30");
    expect(supported.priorNbv).toBe(59000);
    expect(assetSupport(withAssetComparative(current, { fiscalYearEnd: "2024-09-30", loans: [] }), "2025-09-30").priorNbv).toBeNull();
  });
  it("keeps actual zero available, missing inputs incomplete, and land nondepreciating", () => {
    const fully = { ...loan, assetPolicyAdoptions: [], collateralType: "equipment", collateralDepreciableCost: 12000, collateralInServiceDate: "2000-01-01", collateralUsefulLifeYears: 2 };
    expect(assetSupport(fully, "2025-09-30").nbv).toBe(0);
    expect(computeCollateralNbv(fully, new Date(2025, 8, 30), 8, 30)).toBe(0);
    expect(assetSupport({ ...fully, collateralUsefulLifeYears: null }, "2025-09-30").nbv).toBeNull();
    expect(computeCollateralNbv({ ...fully, collateralInServiceDate: null }, new Date(2025, 8, 30), 8, 30)).toBeNull();
    const land = { ...fully, collateralType: "land", collateralLandCost: 20000, collateralInServiceDate: undefined };
    expect(assetSupport(land, "2025-09-30")).toMatchObject({ nbv: 20000, accumulated: 0, depreciation: 0 });
  });
  it("does not aggregate one pledged asset per facility and blocks conflicting shared values", () => {
    const second = { ...loan, id: "two" };
    const result = buildReconciliation([loan, second], "2025-09-30", []);
    expect(result.rows.find(r => r.metric === "asset_cost")?.amount).toBe(100000);
    expect(result.warnings.join()).toContain("counted only");
    expect(aggregateAssetNbv([loan, second], "2025-09-30").value).toBe(85000);
    const conflict = { ...second, assetPolicyAdoptions: [{ ...adoption, cost: 90000 }] };
    expect(buildReconciliation([loan, conflict], "2025-09-30", []).rows.find(r => r.metric === "asset_cost")?.amount).toBeNull();
    expect(aggregateAssetNbv([loan, conflict], "2025-09-30").value).toBeNull();
    expect(buildReconciliation([{ ...loan, assetPolicyAdoptions: [] }, { ...second, assetPolicyAdoptions: [] }], "2025-09-30", []).rows.find(r => r.metric === "asset_cost")?.amount).toBeNull();
  });
  it("includes a single supported legacy asset without requiring policy reassessment or an asset key", () => {
    const cap = { ...loan, isCapitalLease: true, assetCost: 50000, assetUsefulLife: 8, assetPolicyAdoptions: [] };
    const result = buildReconciliation([cap], "2025-09-30", []);
    const a = assetSupport(cap, "2025-09-30");
    expect(result.rows.find(r => r.metric === "asset_cost")?.amount).toBe(50000);
    expect(result.rows.find(r => r.metric === "accumulated")?.amount).toBe(-a.accumulated!);
    expect(result.rows.find(r => r.metric === "depreciation")?.amount).toBe(a.depreciation);
    expect(result.rows.every(r => !r.issue)).toBe(true);
    expect(buildReconciliation([{ ...cap, assetUsefulLife: null }], "2025-09-30", []).rows.find(r => r.metric === "asset_cost")?.amount).toBeNull();
    // Even across lender groups, an unidentified second asset might duplicate the first.
    expect(buildReconciliation([cap, { ...loan, id: "two", counterparty: "Other lender" }], "2025-09-30", []).rows.find(r => r.population === "Capital leases" && r.metric === "asset_cost")?.amount).toBeNull();
  });
  it("keeps loan and capital-lease lender populations separate", () => {
    const cap = { ...loan, id: "cap", isCapitalLease: true, assetCost: 50000, assetUsefulLife: 8, assetPolicyAdoptions: [] };
    const result = buildReconciliation([loan, cap], "2025-09-30", []);
    expect(new Set(result.rows.map(r => r.population))).toEqual(new Set(["Loans", "Capital leases"]));
    expect(assetSupport(cap, "2025-09-30").cost).toBe(50000);
  });
});
describe("staff-facing reconciliation descriptions", () => {
  it("renders keys readably without changing saved identifiers or lender names", () => {
    expect(reconciliationKeyLabel("capital_leases|Unassigned lender|long_term")).toBe("Capital leases — Unassigned lender — Long-term liabilities");
    expect(reconciliationKeyLabel("loans|Example lender")).toBe("Loans — Example lender");
  });
  it("does not infer ownership from legacy economic-life depreciation", () => {
    expect(leaseOwnershipExplanation({ ...loan, isCapitalLease: true }, "2025-09-30")).toContain("No ownership transfer or bargain purchase option is recorded");
    expect(leaseOwnershipExplanation({ ...loan, isCapitalLease: true }, "2025-09-30")).toContain("legacy lease retains");
    expect(leaseOwnershipExplanation({ ...loan, bargainPurchaseOption: true }, "2025-09-30")).toContain("A bargain purchase option is recorded");
  });
  it("distinguishes a later owned buyout and only from its effective date", () => {
    const bought = { ...loan, leaseChanges: [{ kind: "buyout", ownership: "owned", effectiveDate: "2025-08-01" }] } as Loan;
    expect(leaseOwnershipExplanation(bought, "2025-09-30")).toContain("Owned following the buyout on 2025-08-01");
    expect(leaseOwnershipExplanation(bought, "2025-07-31")).not.toContain("Owned following");
  });
});
describe("balanced adjusting entries without plugs", () => {
  it("distinguishes blank, explicit zero and a matched balance", () => {
    const r = row("current", -100);
    expect(reconciliationDifference(r, input(r, null))).toBeNull();
    expect(reconciliationDifference(r, input(r, 0))).toBe(-100);
    expect(reconciliationDifference(r, input(r, -100))).toBe(0);
    expect(proposeReconciliationEntries([r], [input(r, -100)])).toEqual([]);
  });
  it.each([1, -1])("reclassifies balances with correct debit/credit direction %s", (direction) => {
    const rows = [row("current", -200), row("long_term", -800)];
    const entries = proposeReconciliationEntries(rows, [input(rows[0], -200 + 100 * direction), input(rows[1], -800 - 100 * direction)]);
    expect(entries).toHaveLength(1);
    expect(entries[0].lines.reduce((s, l) => s + l.debit - l.credit, 0)).toBe(0);
    expect(entries[0].lines[0][direction === 1 ? "credit" : "debit"]).toBe(100);
  });
  it.each(["depreciation", "payment_interest", "new_recognition", "settlement"] as const)("supports evidence-based %s rather than an invented offset", treatment => {
    const metrics = { depreciation: ["depreciation", "accumulated"], payment_interest: ["interest", "current"], new_recognition: ["asset_cost", "current"], settlement: ["current", "settlement_cash"] }[treatment];
    const rows = [row(metrics[0], 100), row(metrics[1], -100)];
    const inputs = rows.map(r => input(r, 0, treatment));
    expect(proposeReconciliationEntries(rows, inputs)).toHaveLength(1);
    expect(proposeReconciliationEntries(rows, [{ ...inputs[0], sourceReference: "" }, inputs[1]])).toEqual([]);
    expect(proposeReconciliationEntries(rows, [{ ...inputs[0], amount: -1 }, inputs[1]])).toEqual([]);
    expect(proposeReconciliationEntries(rows, inputs.map(i => ({ ...i, treatment: "already_recorded" })))).toEqual([]);
  });
});
describe("serialized reconciliation workpapers", () => {
  const rows = buildReconciliation([loan], "2025-09-30", []).rows;
  const state: ReconciliationState = { version: 2, contextFingerprint: "source-context", rows: rows.map(r => input(r, r.amount)), scopeExplanation: "Supported population only",
    reviewStatus: "current", confirmations: [], loans: [loan], fiscalYearEnd: "2025-09-30", clientName: "Synthetic client" };
  it("matches equivalent JSONB evidence independently of property ordering and exports stale reviews as labelled evidence", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ ...state, reviewStatus: "stale" }), { status: 200, headers: { "Content-Type": "application/json" } }));
    try {
      const unordered = { ...loan, assetPolicyAdoptions: [Object.fromEntries(Object.entries(adoption).reverse()) as unknown as AssetPolicyAdoption] };
      await expect(reconciliationForExport("file", [unordered], "2025-09-30")).resolves.toMatchObject({ reviewStatus: "stale" });
      await expect(reconciliationForExport("file", [unordered], "2026-09-30")).rejects.toThrow("Reload");
      await expect(reconciliationForExport("file", [{ ...unordered, currentRevisionHash: "changed" }], "2025-09-30")).rejects.toThrow("Reload");
    } finally { fetcher.mockRestore(); }
  });
  it("preserves blanks and formula-linked signed differences, including zero cached results", async () => {
    const blank = { ...state, rows: state.rows.map((r, i) => ({ ...r, amount: i === 0 ? null : r.amount })) };
    for (const wb of [buildReconciliationWorkbook(blank), buildFileWorkbook({ clientName: state.clientName, fiscalYearEnd: state.fiscalYearEnd, loans: [loan], reconciliation: blank }, true)!]) {
      const reopened = XLSX.read(await wb.xlsx.writeBuffer(), { type: "buffer", bookFiles: true });
      expect(reopened.SheetNames).toContain("Reconciliation");
      const sheet = reopened.Sheets.Reconciliation;
      expect(sheet.E6.f).toBe('IF(OR(C6="",D6=""),"",ROUND(D6-C6,2))');
      expect(sheet.E7.v).toBe(0);
      expect(sheet.E7.f).toContain("D7-C7");
      expect(sheet.C6?.v == null || sheet.C6.v === "").toBe(true);
    }
  });
  it("includes review/source context and no journal entry for fully matched amounts in PDF support", () => {
    const sections = reconciliationWorkpaperSections(state, excelNumbers);
    expect(sections[0].notes?.join()).toContain("source-context");
    expect(sections[1].rows).toEqual([]);
    const pdf = renderReconciliationPdf(state);
    expect(pdf.output("arraybuffer").byteLength).toBeGreaterThan(1000);
  });
  it("uses authoritative prior asset costs in combined PDFs and withholds missing comparative evidence", () => {
    const current = { ...loan, assetPolicyAdoptions: [], collateralDepreciableCost: 120000, rolledFromId: "old" };
    const old = { ...loan, id: "old", assetPolicyAdoptions: [], collateralDepreciableCost: 40000 };
    const input = { clientName: "Synthetic", fiscalYearEnd: "2025-09-30", loans: [current], priorYearRequired: true,
      priorYear: { fiscalYearEnd: "2024-09-30", loans: [old] } };
    const findPrior = (wps: ReturnType<typeof buildFileWorkpapers>) => wps[0].sections.find(s => s.title === "Asset Cost, Depreciation and NBV Support")!.rows.find(r => r[0] === "Prior-year NBV")![1];
    expect(findPrior(buildFileWorkpapers(input, excelNumbers))).toBe(59000);
    const spy = vi.spyOn(PrintReport.prototype, "table");
    try {
      expect(renderFileWorkpapersPdf(input)!.output("arraybuffer").byteLength).toBeGreaterThan(1000);
      expect(spy.mock.calls.some(([table]) => table.title === "Asset Cost, Depreciation and NBV Support" &&
        table.rows.some(row => row[0] === "Prior-year NBV" && String(row[1]).includes("59,000")))).toBe(true);
      spy.mockClear();
      const unavailable = { ...input, priorYear: undefined };
      expect(findPrior(buildFileWorkpapers(unavailable, excelNumbers))).toMatch(/Incomplete/);
      expect(renderFileWorkpapersPdf(unavailable)!.output("arraybuffer").byteLength).toBeGreaterThan(1000);
      expect(spy.mock.calls.some(([table]) => table.title === "Asset Cost, Depreciation and NBV Support" &&
        table.rows.some(row => row[0] === "Prior-year NBV" && String(row[1]).includes("Incomplete")))).toBe(true);
    } finally { spy.mockRestore(); }
  });
});
