import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { buildFileWorkbook } from "./file-report-workbook";
import { file, loan } from "./excel-example-data";
import { annualAmounts, buildAnnualWorkbookRows, prepareWorkbookInput, workpaperAssetNbv } from "./workbook-annual-support";
import { buildFileWorkpapers, excelNumbers, type FileWorkpaperInput } from "./workpaper-export";
import { buildAssetDepreciationSchedule, calculateBookedSchedule } from "./aspe-utils";
import { parseISO } from "date-fns";

const rows = (input: FileWorkpaperInput) => {
  const prepared = prepareWorkbookInput(input);
  return buildAnnualWorkbookRows(prepared, buildFileWorkpapers(prepared, excelNumbers));
};
const data = (ws: XLSX.WorkSheet) => XLSX.utils.sheet_to_json<Array<string | number>>(ws, { header: 1 });
describe("annual payment and asset support", () => {
  it("uses exact fiscal-date boundaries and excludes unpaid balloons and grace accretion", () => {
    const l = { ...loan, startDate: "2024-10-01", firstPaymentDate: "2024-11-01",
      graceMonths: 2, graceInterestTreatment: "capitalized", balloonPayment: 15000, activeEvents: [] };
    const actual = annualAmounts(l, "2025-09-30");
    const paid = calculateBookedSchedule(l).schedule.filter(r => r.date > parseISO("2024-09-30") && r.date <= parseISO("2025-09-30") && r.payment > 0 && !r.isGrace);
    expect(actual.total).toBeCloseTo(paid.reduce((a, r) => a + r.payment, 0), 8);
    expect(actual.principal! + actual.interest!).toBeCloseTo(actual.total, 8);
    expect(actual.principal).toBeGreaterThan(0);
    const matured = { ...l, termYears: 1, termMonths: 12, graceMonths: 0 };
    const amounts = annualAmounts(matured, "2025-09-30");
    const sched = calculateBookedSchedule(matured).schedule;
    expect(sched.at(-1)!.balance).toBeGreaterThan(0);
    expect(amounts.total).toBeCloseTo(sched.filter(r => r.date <= parseISO("2025-09-30")).reduce((a, r) => a + r.payment, 0), 8);
  });
  it("uses the leased-asset depreciation basis and retains a genuine zero NBV", () => {
    const capital = { ...loan, isCapitalLease: true, assetCost: 60000, assetUsefulLife: 5,
      startDate: "2024-01-01", activeEvents: [] };
    const support = buildAssetDepreciationSchedule(60000, capital.startDate, "straight_line", 5, 0, 0, 11, 31);
    expect(workpaperAssetNbv(capital, "2025-12-31")).toBe(support.find(r => r.fiscalYear === 2025)!.closingNbv);
    expect(workpaperAssetNbv(capital, "2040-12-31")).toBe(0);
    const secured = { ...capital, isCapitalLease: false, collateralType: "equipment", collateralDepreciableCost: 12000,
      collateralInServiceDate: "2024-01-01", collateralMethod: "straight_line", collateralUsefulLifeYears: 2 };
    expect(workpaperAssetNbv(secured, "2024-12-31")).toBe(6000);
    expect(workpaperAssetNbv(secured, "2040-12-31")).toBe(0);
    expect(workpaperAssetNbv(loan, "2026-12-31")).toBeNull();
  });
  it("does not fabricate an interest/principal split for operating rent", () => {
    const actual = annualAmounts(file.loans[2], file.fiscalYearEnd);
    expect(actual).toMatchObject({ nbv: null, principal: null, interest: null });
    expect(actual.total).toBeGreaterThan(0);
  });
});

describe("comparative population", () => {
  const old = { ...loan, id: "old", startDate: "2024-01-01", firstPaymentDate: "2024-02-01", activeEvents: [] };
  const current = { ...old, id: "new", rolledFromId: old.id, interestRate: 9 };
  const input: FileWorkpaperInput = { ...file, loans: [current], priorYearRequired: true,
    priorYear: { fiscalYearEnd: "2025-12-31", loans: [old, { ...old, id: "old-only" }] } };
  it("uses prior saved terms and retains prior-only agreements", () => {
    const result = rows(input);
    expect(result).toHaveLength(2);
    expect(result[0].prior).toEqual(annualAmounts(old, "2025-12-31"));
    expect(result[0].prior).not.toEqual(annualAmounts(current, "2025-12-31"));
    expect(result[1]).toMatchObject({ priorOnly: true, current: null, loan: { id: "old-only" } });
  });
  it("handles a valid roll-forward with zero carried agreements", () => {
    const result = rows({ ...input, loans: [] });
    expect(result).toHaveLength(2);
    expect(result.every(row => row.priorOnly)).toBe(true);
    expect(buildFileWorkbook({ ...input, loans: [] }, true)!.getWorksheet("Annual Summary")).toBeDefined();
  });
  it("keeps table names globally unique with continuing and prior-only agreements plus repayment summaries", async () => {
    const wb = buildFileWorkbook(input, true)!;
    expect(wb.getWorksheet("Loan Repayment Summary")).toBeDefined();
    expect(wb.worksheets.some(sheet => sheet.name.includes("Prior Detail"))).toBe(true);
    const book = XLSX.read(await wb.xlsx.writeBuffer(), { type: "buffer", bookFiles: true }) as XLSX.WorkBook & {
      files: Record<string, { content: Uint8Array }>;
    };
    const names = Object.entries(book.files).filter(([path]) => /^xl\/tables\/table\d+\.xml$/.test(path))
      .map(([, entry]) => /<table\b[^>]*\bdisplayName="([^"]+)"/.exec(new TextDecoder().decode(entry.content))![1].toLowerCase());
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
    expect(names.some(name => name.startsWith("repaymentsummary_"))).toBe(true);
  });
  it("never matches by duplicate name or lender number", () => {
    const result = rows({ ...input, loans: [{ ...current, rolledFromId: null, agreementNumber: "Same" }],
      priorYear: { fiscalYearEnd: "2025-12-31", loans: [{ ...old, agreementNumber: "Same" }] } });
    expect(result).toHaveLength(2);
    expect(result[0].prior).toBeNull();
  });
  it("labels reconstruction without a prior file and fails closed for required missing evidence", () => {
    expect(rows({ ...file, loans: [old] })[0].basis).toContain("reconstructed");
    expect(() => rows({ ...file, priorYearRequired: true })).toThrow("Prior Year-End File");
    expect(() => rows({ ...file, loans: [{ ...old, predecessorAgreementId: "missing" }] })).toThrow("predecessor");
    expect(() => rows({ ...file, loans: [{ ...old, predecessorAgreementId: old.id }] })).toThrow("cycle");
  });
});

it("serializes linked source formulas, cached totals and safe internal navigation", async () => {
  const input = { ...file, loans: file.loans.map((l, i) => ({ ...l, agreementNumber: `000${i}-X`,
    fileReference: `LL.20${i}`, name: `Lender's "quoted" / agreement [${i}]`,
    ...(l.isCapitalLease ? { assetCost: 60000, assetUsefulLife: 5 } : {}) })) };
  const wb = buildFileWorkbook(input, true)!;
  const book = XLSX.read(await wb.xlsx.writeBuffer(), { type: "buffer", cellFormula: true, bookFiles: true });
  const annual = book.Sheets["Annual Summary"], lead = book.Sheets["Lead Sheet"];
  expect(data(annual)[4]).toEqual(expect.arrayContaining(["Loan/Lease No.", "Engagement File Reference", "Current NBV", "Prior Total payments"]));
  expect(annual.C6).toMatchObject({ t: "s", v: "0000-X" });
  expect(annual.D6.v).toBe("LL.200");
  expect(annual.F6.f).toContain("Detail");
  expect(annual.H6.f).toContain("Detail");
  expect(annual.I6.v).toBeCloseTo(annual.G6.v + annual.H6.v, 8);
  expect(annual.I9.f).toContain("SUBTOTAL");
  expect(annual.I9.v).toBeCloseTo(annual.I6.v + annual.I7.v + annual.I8.v, 8);
  expect(lead.J6.v).toBe("0000-X");
  expect(lead.K6.v).toBe("LL.200");
  expect(lead.L6.f).toMatch(/^HYPERLINK\("#'/);
  expect(lead.M7.v).toBeGreaterThan(0);
  expect(lead.E6.f).toContain("Detail");
  for (const name of book.SheetNames) {
    const ws = book.Sheets[name];
    if (name !== "Lead Sheet") {
      const cells = Object.values(ws).filter(v => v && typeof v === "object" && "f" in v);
      expect(cells.some(c => c.f?.includes('HYPERLINK("#\'Lead Sheet\'!A1"'))).toBe(true);
    }
    for (const [address, cell] of Object.entries(ws)) {
      if (address.startsWith("!")) continue;
      expect(cell.f ?? "").not.toMatch(/#REF!|NaN|Infinity/);
      if (cell.f?.startsWith("HYPERLINK")) {
        const match = /^HYPERLINK\("#'((?:[^']|'')+)'!A1",/.exec(cell.f);
        expect(match, cell.f).not.toBeNull();
        expect(book.SheetNames).toContain(match![1].replace(/''/g, "'").replace(/""/g, '"'));
      }
    }
  }
  const detailName = book.SheetNames.find(n => n.startsWith("01 Detail"))!;
  const sourceRows = data(book.Sheets[detailName]);
  const principalRow = sourceRows.findIndex(r => r[0] === "Current — principal paid") + 1;
  expect(book.Sheets[detailName][`B${principalRow}`].f).toMatch(/^SUMIFS\('/);
  const schedule = book.Sheets[book.SheetNames.find(n => n.startsWith("01 Schedule"))!];
  expect(schedule.G6.f).toBe("MAX(0,MIN(C6,D6))");
  expect(schedule.H6.f).toBe("MAX(0,C6-G6)");
});
