import type { CellValue, Worksheet, Workbook } from "exceljs";
import { format, parseISO, subYears } from "date-fns";
import { amount, calendarDay, column, dateFormat, font, heading, moneyFormat, rateFormat, reportTable, workpaperHeader } from "./excel-report-style";
import type { AnnualWorkbookRow, AnnualAmounts } from "./workbook-annual-support";
import type { AmortizationRow } from "@workspace/amortization";
import { reviewAssetNbv } from "./asset-support";
import { effectiveLeaseBuyout } from "./aspe-utils";

export const sheetRef = (name: string) => `'${name.replace(/'/g, "''")}'`;
export function worksheetLink(name: string, text = name) {
  // Formula hyperlinks avoid ExcelJS's duplicate external relationship/location
  // serialization for internal links. Escape displayed text, never execute it.
  const quote = (value: string) => value.replace(/"/g, '""');
  return { formula: `HYPERLINK("#${quote(sheetRef(name))}!A1","${quote(text)}")`, result: text };
}
export function backToLeadSheet(ws: Worksheet, columnIndex: number) {
  const c = ws.getCell(1, columnIndex);
  c.value = worksheetLink("Lead Sheet", "Back to Lead Sheet");
  c.font = { ...font, color: { argb: "FF0563C1" }, underline: true };
  ws.getColumn(columnIndex).width = Math.max(ws.getColumn(columnIndex).width ?? 0, 26);
}
const formula = (formula: string, result: number | string | Date): CellValue => ({ formula, result });
export function sourceFormula(ws: Worksheet, address: string): CellValue {
  const cell = ws.getCell(address), value = cell.value;
  // ExcelJS's Cell.value getter drops a falsy formula result; Cell.result
  // retains a legitimate cached zero.
  const result = value && typeof value === "object" && "formula" in value ? cell.result : value;
  return formula(`${sheetRef(ws.name)}!${address}`, typeof result === "number" || typeof result === "string" || result instanceof Date ? result : "");
}

/**
 * Arithmetic helpers split saved payments without rebuilding amortization.
 * D includes only cash principal, including for all-in buyouts; unpaid accrual
 * stays on a zero-payment row and must not be classified as interest paid.
 */
export function paymentHelperColumns(ws: Worksheet, rows: AmortizationRow[], start = 5) {
  ws.getCell(start, 7).value = "Principal paid";
  ws.getCell(start, 8).value = "Interest paid";
  for (const [index, row] of rows.entries()) {
    const r = start + index + 1;
    const paid = Math.max(0, Math.min(row.payment, row.principal));
    ws.getCell(r, 7).value = formula(`MAX(0,MIN(C${r},D${r}))`, paid);
    ws.getCell(r, 8).value = formula(`MAX(0,C${r}-G${r})`, Math.max(0, row.payment - paid));
  }
  for (const col of [7, 8]) { ws.getColumn(col).width = 21; ws.getColumn(col).numFmt = moneyFormat; }
}

export type SummarySupport = { ws: Worksheet; cells: Record<string, string>; row: AnnualWorkbookRow };
/** Visible source cells make rollups traceable and deliberately editable. */
export function writeSummarySupport(
  ws: Worksheet, start: number, row: AnnualWorkbookRow, yearEnd: string,
  currentSchedule?: Worksheet, priorSchedule?: Worksheet, debt?: (string | number | Date)[],
): SummarySupport {
  heading(ws, start, 2, "Linked Summary Support", true);
  const cells: Record<string, string> = {};
  const add = (key: string, label: string, value: CellValue, numeric = false) => {
    const r = ++start;
    ws.getCell(r, 1).value = label; ws.getCell(r, 1).font = font;
    ws.getCell(r, 2).value = value; ws.getCell(r, 2).font = font;
    if (numeric) ws.getCell(r, 2).numFmt = moneyFormat;
    cells[key] = `B${r}`;
  };
  add("name", "Name", row.loan.name);
  add("type", "Type", debt ? String(debt[1]) : row.workpaper.typeLabel);
  add("agreement", "Loan/Lease No.", row.loan.agreementNumber || "Not recorded");
  add("reference", "Engagement File Reference", row.loan.fileReference || "Not recorded");
  add("basis", "Comparative basis", row.basis);
  add("currentEnd", "Current fiscal year end", calendarDay(parseISO(yearEnd)));
  ws.getCell(cells.currentEnd).numFmt = dateFormat;
  add("priorEnd", "Prior fiscal year end", calendarDay(parseISO(row.priorEnd)));
  ws.getCell(cells.priorEnd).numFmt = dateFormat;
  const annual = (prefix: string, values: AnnualAmounts | null, end: string, sched?: Worksheet) => {
    const assetLoan = prefix === "Prior" ? row.priorLoan : row.loan;
    const missingNbv = row.workpaper.typeLabel === "Operating Lease" ? "Not applicable"
      : assetLoan && !assetLoan.isCapitalLease && !assetLoan.collateralType ? "No collateral recorded" : "Unavailable";
    add(`${prefix}Nbv`, `${prefix} — asset NBV`, values ? values.nbv ?? missingNbv : "Unavailable", true);
    if (assetLoan?.isCapitalLease) {
      const buyout = effectiveLeaseBuyout(assetLoan, end);
      add(`${prefix}NbvScope`, `${prefix} — leased-NBV scope`, buyout
        ? `Excluded from ${buyout.effectiveDate}: confirmed buyout (${buyout.ownership}). Any retained owned-asset NBV is separate; recorded security is unchanged.`
        : "Leased asset included; nil liability or term expiry alone does not establish a buyout.");
    }
    for (const [key, label, col] of [["principal", "principal paid", "G"], ["interest", "interest paid", "H"], ["total", "total payments", "C"]] as const) {
      const value = values?.[key];
      let v: CellValue = !values ? "Unavailable" : value ?? "Not applicable";
      if (typeof value === "number" && sched) {
        const last = sched.rowCount - 1; // excludes schedule totals
        const source = `${sheetRef(sched.name)}!`;
        const endCell = cells[prefix === "Current" ? "currentEnd" : "priorEnd"];
        const startDate = subYears(parseISO(end), 1);
        const startFormula = `DATE(${startDate.getFullYear()},${startDate.getMonth() + 1},${startDate.getDate()})`;
        v = formula(`SUMIFS(${source}$${col}$6:$${col}$${last},${source}$B$6:$B$${last},">"&${startFormula},${source}$B$6:$B$${last},"<="&${endCell})`, value);
      }
      if (key === "total" && values && values.principal !== null && values.interest !== null) {
        v = formula(`${cells[`${prefix}principal`]}+${cells[`${prefix}interest`]}`, values.total);
      }
      add(`${prefix}${key}`, `${prefix} — ${label}`, v, true);
    }
  };
  annual("Current", row.current, yearEnd, currentSchedule);
  annual("Prior", row.prior, row.priorEnd, priorSchedule);
  if (debt) {
    add("rate", "Stated rate", Number(debt[2]));
    ws.getCell(cells.rate).numFmt = rateFormat;
    add("maturity", "Maturity date", debt[3]);
    ws.getCell(cells.maturity).numFmt = dateFormat;
    for (const [key, label, index] of [["balance", "Year-end liability", 4], ["current", "Current portion", 5],
      ["longTerm", "Long-term portion", 6], ["expense", "Interest expense", 7]] as const) {
      add(key, label, key === "longTerm" ? formula(`${cells.balance}-${cells.current}`, Number(debt[index])) : Number(debt[index]), true);
    }
  }
  ws.getCell(++start, 1).value = "Payments follow the saved schedule, not bank-confirmed transactions. Principal/interest are booked payment components; accrued but unpaid interest and unpaid balloons are excluded. Operating rent is total payments only.";
  ws.mergeCells(start, 1, start, 2); ws.getCell(start, 1).alignment = { wrapText: true }; ws.getRow(start).height = 65;
  ws.getCell(++start, 1).value = "Edit source amounts here or saved payment rows to update linked summaries. Rate, term and accounting-model changes must be made in the application and re-exported.";
  ws.mergeCells(start, 1, start, 2); ws.getCell(start, 1).alignment = { wrapText: true }; ws.getRow(start).height = 50;
  return { ws, cells, row };
}

export function annualSummarySheet(wb: Workbook, supports: SummarySupport[], client: string, yearEnd: string) {
  const ws = wb.getWorksheet("Annual Summary") ?? wb.addWorksheet("Annual Summary");
  workpaperHeader(ws, 14, client, format(parseISO(yearEnd), "MMMM d, yyyy"));
  heading(ws, 3, 14, "Annual Summary — Current and Prior Fiscal Years");
  const columns = [column("Name", 40), column("Type", 24), column("Loan/Lease No.", 24),
    column("Engagement File Reference", 28), column("Details tab", 40),
    ...["Current", "Prior"].flatMap(p => ["NBV", "Principal paid", "Interest paid", "Total payments"].map(h => amount(`${p} ${h}`, true))),
    column("Comparative basis", 60)];
  const keys = ["CurrentNbv", "Currentprincipal", "Currentinterest", "Currenttotal", "PriorNbv", "Priorprincipal", "Priorinterest", "Priortotal"];
  reportTable(ws, "AnnualSummary", 5, columns, supports.map(s => [
    ...["name", "type", "agreement", "reference"].map(key => sourceFormula(s.ws, s.cells[key])),
    worksheetLink(s.ws.name),
    ...keys.map(key => sourceFormula(s.ws, s.cells[key])),
    sourceFormula(s.ws, s.cells.basis),
  ]), "Total", true);
  const reviewNotes: string[] = [];
  // reportTable caches only raw numeric inputs. Cache linked-formula totals too.
  keys.forEach((key, index) => {
    if (key === "CurrentNbv" || key === "PriorNbv") {
      const prior = key === "PriorNbv";
      const aggregate = reviewAssetNbv(supports.map(s => prior ? s.row.priorLoan : s.row.priorOnly ? null : s.row.loan), prior ? supports[0]?.row.priorEnd ?? yearEnd : yearEnd);
      for (const issue of aggregate.issues) {
        const support = supports[issue.index];
        reviewNotes.push(`${prior ? "Prior" : "Current"} NBV — ${support.row.loan.name} [${support.ws.name}]: ${issue.reason}`);
      }
      const refs = aggregate.included.map(i => `${index === 0 ? "F" : "J"}${6 + i}`);
      ws.getCell(6 + supports.length, index + 6).value = aggregate.value == null ? "Incomplete — confirm asset identities" :
        formula(refs.length ? `SUM(${refs.join(",")})` : "0", aggregate.value);
      return;
    }
    const sum = supports.reduce((total, s) => {
      const v = s.ws.getCell(s.cells[key]).value;
      return total + (typeof v === "number" ? v : v && typeof v === "object" && "result" in v && typeof v.result === "number" ? v.result : 0);
    }, 0);
    ws.getCell(6 + supports.length, index + 6).value = formula(`SUBTOTAL(109,AnnualSummary[${columns[index + 5].name}])`, sum);
  });
  const note = 8 + supports.length;
  ws.mergeCells(note, 1, note, 14);
  ws.getCell(note, 1).value = `Current year end: ${yearEnd}. Prior year end: ${supports[0]?.row.priorEnd ?? "Not available"}. Capital-lease NBV excludes confirmed buyouts from their effective date, even when the asset is retained; owned-asset depreciation remains separate. Prior NBV follows prior-date eligibility. Per-facility asset NBVs can repeat for shared collateral; NBV totals count confirmed asset identities once. Missing/conflicting identities make the aggregate incomplete, not zero. Operating-lease NBV/principal/interest are not applicable. Other totals sum available amounts only.`;
  ws.getCell(note, 1).alignment = { wrapText: true }; ws.getRow(note).height = 75;
  if (reviewNotes.length) {
    heading(ws, note + 2, 14, "NBV totals — agreements requiring review", true);
    reviewNotes.forEach((text, index) => {
      const row = note + 3 + index;
      ws.mergeCells(row, 1, row, 14);
      ws.getCell(row, 1).value = text;
      ws.getCell(row, 1).alignment = { wrapText: true, vertical: "top" };
      ws.getRow(row).height = 42;
    });
    const row = note + 3 + reviewNotes.length;
    ws.mergeCells(row, 1, row, 14);
    ws.getCell(row, 1).value = "Use distinct asset keys for distinct assets, and the same key only for the same shared asset. Prior-year issues must be reviewed in the prior Year-End File. Re-export after confirming the supporting information; do not change depreciation policy merely to remove this warning.";
    ws.getCell(row, 1).alignment = { wrapText: true };
    ws.getRow(row).height = 42;
  }
  ws.views = [{ state: "frozen", xSplit: 5, ySplit: 5 }];
  backToLeadSheet(ws, 15);
  ws.pageSetup.orientation = "landscape";
}
