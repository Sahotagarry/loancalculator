import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { buildLoanWorkpaper, type WorkpaperLoanInput } from "./workpaper-export";
import { buildAgreementWorkbook } from "./agreement-workbook";

const evidence = {
  assessment: {
    marketRate: 8, financedAmount: 90_000, fairValue: 84_105.66,
    difference: 5894.34, absoluteDifference: 5894.34, basis: "day_one_fixed_contractual_cash_flows",
  },
  reportingContext: { trivialThreshold: "6000", materiality: "20000" },
};
const confirmation = {
  id: "confirmed-1", version: 1, treatment: "trivial", marketEffectiveRate: "8",
  rationaleNote: "Below triviality", confirmedBy: "AB", confirmedAt: "2026-01-02T12:00:00Z",
  canonicalFingerprint: "frozen", contractFingerprint: "contract",
  reportingContextFingerprint: "report", evidenceVersion: "1", calculationVersion: "1", evidence,
};
function workpaper(overrides: Record<string, unknown> = {}) {
  return buildLoanWorkpaper({
    name: "FV example", counterparty: "Lender", principal: "100000", downPayment: "10000",
    interestRate: "1", amortizationYears: 5, termYears: 5, termMonths: 60,
    startDate: "2024-01-01", paymentFrequency: "monthly", paymentTiming: "end",
    ioMonths: 0, balloonPayment: "0", isCapitalLease: false, fvDecision: "trivial", fvRate: null,
    fvDecisionHistory: { status: "current", reviewRequired: false, staleReasons: [], missingRequirements: [], current: confirmation, history: [confirmation] },
    ...overrides,
  } as WorkpaperLoanInput, { clientName: "Example", fiscalYearEnd: "2026-12-31" })!;
}

describe("FV assessment workpaper evidence", () => {
  it.each(["trivial", "immaterial", "use_fv"])("includes the measured difference and confirmed rate for %s", treatment => {
    const section = workpaper({ fvDecision: treatment }).sections.find(s => s.title === "Fair Value Assessment (ASPE 3856)")!;
    const text = JSON.stringify(section.rows);
    expect(text).toContain("5,894.34");
    expect(text).toContain("8.00%");
    expect(text).toContain("6,000");
    expect(text).toContain("20,000");
    expect(text).toContain("Below triviality");
    expect(text).toContain("AB");
    expect(text).not.toContain("Journal entry");
  });
  it("retains the frozen amount even when current loan terms and thresholds differ", () => {
    const section = workpaper({ principal: "200000" }).sections.find(s => s.title.startsWith("Fair Value Assessment"))!;
    expect(JSON.stringify(section.rows)).toContain("5,894.34");
  });
  it("does not invent an assessed amount for a legacy trivial confirmation", () => {
    const historical = { ...confirmation, evidence: {}, marketEffectiveRate: null };
    const wp = workpaper({ fvDecisionHistory: { status: "current", reviewRequired: false, staleReasons: [], missingRequirements: [], current: historical, history: [historical] } });
    const section = wp.sections.find(s => s.title.startsWith("Fair Value Assessment"))!;
    expect(JSON.stringify(section.rows)).toContain("Not retained");
    expect(JSON.stringify(section.rows)).not.toContain("5,894.34");
  });
  it("serializes the assessment amount and rate into the Excel assessment worksheet", async () => {
    const book = buildAgreementWorkbook(workpaper());
    const bytes = await book.xlsx.writeBuffer();
    const opened = XLSX.read(bytes, { type: "array" });
    const sheet = opened.Sheets["Fair Value Assessment (ASPE 3856)".slice(0, 31)];
    const text = JSON.stringify(XLSX.utils.sheet_to_json(sheet, { header: 1 }));
    expect(text).toContain("FV difference assessed (absolute)");
    const rows = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1 });
    expect(rows.find(row => row[0] === "FV difference assessed (absolute)")?.[1]).toBe(5894.34);
    expect(rows.find(row => row[0] === "Market rate assessed")?.[1]).toBe(0.08);
    expect(text).toContain("Confirmed by");
  });
});
