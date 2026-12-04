import type { CellValue, Worksheet } from "exceljs";
import { format, isValid, parse } from "date-fns";
import {
  buildFileWorkpapers,
  buildLeadSheet,
  excelNumbers,
  DEBT_LEAD_HEAD,
  OP_LEAD_HEAD,
  type FileWorkpaperInput,
  type Workpaper,
} from "./workpaper-export";
import {
  amount,
  calendarDay,
  column,
  dateFormat,
  font,
  heading,
  isoDay,
  moneyFormat,
  newBook,
  rateFormat,
  reportTable,
  wrap,
  workpaperHeader,
} from "./excel-report-style";
import { scheduleTable } from "./loan-report-workbook";
import { buildFileRepaymentSummaries } from "./file-repayment-summaries";
import { buildAnnualWorkbookRows, prepareWorkbookInput } from "./workbook-annual-support";
import { annualSummarySheet, backToLeadSheet, paymentHelperColumns, sourceFormula, worksheetLink, writeSummarySupport, type SummarySupport } from "./workbook-summary-sheets";
import { calculateBookedSchedule } from "./aspe-utils";
import { buildReconciliation, reconciliationDifference, RECONCILIATION_SIGN_CONVENTION } from "./reconciliation";
import { reconciliationWorkpaperSections } from "./workpaper-export";

type Section = Workpaper["sections"][number];
const ref = (i: number) => String(i + 1).padStart(2, "0");
function tabName(index: number, purpose: string, name: string) {
  const prefix = `${ref(index)} ${purpose} - `;
  // ExcelJS does not escape ASCII apostrophes in generated Print_Titles
  // references. A typographic apostrophe keeps the tab readable and valid.
  const safe = name.replace(/'/g, "\u2019").replace(/[\\/?*[\]:\x00-\x1f]/g, " ").trim() || "Agreement";
  return (prefix + safe).slice(0, 31).replace(/[\uD800-\uDBFF'\s]+$/g, "");
}
function reportDate(value: string) {
  const iso = isoDay(value);
  if (iso instanceof Date) return iso;
  const d = parse(value, "MMMM d, yyyy", new Date(2000, 0, 1));
  return isValid(d) && format(d, "MMMM d, yyyy") === value ? calendarDay(d) : value;
}
/** Section builders also feed PDF; type only known financial/date fields, never arbitrary evidence. */
function detailValue(
  section: Section,
  row: (string | number)[],
  i: number,
): { value: CellValue; fmt?: string } {
  const v = row[i],
    key = String(row[0]),
    head = section.head[i];
  if (v === "") return { value: null };
  if (i === 0 && head === "Fiscal year" && /^\d{4}$/.test(String(v))) return { value: Number(v) };
  if (
    typeof v === "string" &&
    (head === "Date" ||
      head === "Effective" ||
      (head === "Fiscal year" && i === 0) ||
      (i === 1 && ["Start date", "Maturity date", "First payment date", "Effective date"].includes(key)))
  ) {
    const d = reportDate(v);
    if (d instanceof Date) return { value: d, fmt: dateFormat };
  }
  if (typeof v === "number") {
    const fmt = [
      "Stated rate",
      "Market (effective) rate",
      "Discount rate used",
      "Original effective rate",
    ].includes(key)
      ? rateFormat
      : key === "Settlement month" || head === "Fiscal year"
        ? "0"
        : moneyFormat;
    return { value: v, fmt };
  }
  return { value: v };
}
function detailSheet(ws: Worksheet, wp: Workpaper, index: number, summary = false) {
  const n = Math.max(2, ...wp.sections.map((s) => s.head.length));
  for (let i = 1; i <= n; i++) ws.getColumn(i).width = i === 1 ? 47 : i === 2 ? 56 : 26;
  workpaperHeader(ws, n, wp.clientName, wp.fyeLabel);
  heading(ws, 3, n, summary ? wp.typeLabel : `${ref(index)} · ${wp.loanName} — ${wp.typeLabel} Workpaper`);
  let row = 4;
  wp.sections.forEach((s, idx) => {
    heading(ws, row++, n, s.title, true);
    if (s.head.length === 1) {
      ws.getCell(row++, 1).value = s.head[0];
      for (const [value] of s.rows) {
        ws.mergeCells(row, 1, row, n);
        const c = ws.getCell(row, 1);
        c.value = value;
        c.font = font;
        c.alignment = { wrapText: true };
        wrap(ws, row, String(value), 98);
        row++;
      }
    } else {
      // Keep the capital-lease interest deduction and obligation outside the
      // filterable maturities; neither belongs in the minimum-payment subtotal.
      const totalAt =
        s.head[0] === "Fiscal year"
          ? s.rows.findIndex((r) => r[0] === "Total" || r[0] === "Total minimum lease payments")
          : -1;
      const summed = totalAt >= 0;
      const values = (summed ? s.rows.slice(0, totalAt) : s.rows).map((r) =>
        r.map((_, i) => detailValue(s, r, i)),
      );
      const first = row;
      row =
        reportTable(
          ws,
          `${summary ? "RepaymentSummary" : "Detail"}_${index + 1}_${idx + 1}`,
          row,
          s.head.map((h, i) =>
            column(
              h,
              i === 0 ? 47 : i === 1 ? 56 : 26,
              undefined,
              (summed && i === 1) || h === "Debit" || h === "Credit",
            ),
          ),
          values.map((r) => r.map((c) => c.value)),
          summed ? String(s.rows[totalAt][0]) : "Total",
        ) + 1;
      values.forEach((r, ri) =>
        r.forEach(({ fmt }, ci) => {
          if (fmt) ws.getCell(first + ri + 1, ci + 1).numFmt = fmt;
        }),
      );
      if (summed) {
        ws.getCell(row - 1, 2).numFmt = moneyFormat;
        for (const support of s.rows.slice(totalAt + 1)) {
          support.forEach((_, i) => {
            const { value, fmt } = detailValue(s, support, i),
              c = ws.getCell(row, i + 1);
            c.value = value;
            c.font = font;
            if (fmt) c.numFmt = fmt;
          });
          row++;
        }
      }
      for (const h of ["Debit", "Credit"])
        if (s.head.includes(h)) ws.getCell(row - 1, s.head.indexOf(h) + 1).numFmt = moneyFormat;
    }
    for (const note of s.notes ?? []) {
      ws.mergeCells(row, 1, row, n);
      const c = ws.getCell(row, 1);
      c.value = note;
      c.font = { ...font, italic: true };
      c.alignment = { wrapText: true };
      wrap(ws, row, note, 98);
      row++;
    }
    row++;
  });
  return row;
}
export function buildFileWorkbook(input: FileWorkpaperInput, includeDetails: boolean) {
  if (includeDetails) input = prepareWorkbookInput(input);
  const workpapers = buildFileWorkpapers(input, excelNumbers);
  const annual = includeDetails ? buildAnnualWorkbookRows(input, workpapers) : [];
  if (!workpapers.length && !annual.length) return null;
  const lead = buildLeadSheet(input, workpapers, excelNumbers);
  const wb = newBook(),
    ws = wb.addWorksheet("Lead Sheet");
  if (includeDetails) wb.addWorksheet("Annual Summary");
  const indices = workpapers.map((w, i) => ({ operating: w.typeLabel === "Operating Lease", ref: ref(i) }));
  const debts = indices.filter((x) => !x.operating),
    leases = indices.filter((x) => x.operating);
  ws.getColumn(1).width = 41;
  ws.getColumn(2).width = 38;
  workpaperHeader(ws, includeDetails ? 13 : 9, input.clientName, lead.fyeLabel);
  heading(ws, 3, includeDetails ? 13 : 9, "Debt & Lease Lead Sheet");
  let row = 4;
  let debtStart = 0, operatingStart = 0;
  if (lead.debtRows.length) {
    heading(ws, row++, 9, "Loans & Capital Leases", true);
    debtStart = row + 1;
    row =
      reportTable(
        ws,
        "DebtLead",
        row,
        DEBT_LEAD_HEAD.map((h, i) =>
          i >= 4
            ? amount(h, true)
            : column(h, [41, 38, 16, 23][i], i === 2 ? rateFormat : i === 3 ? dateFormat : undefined),
        ).concat(column("Ref.", 10), ...(includeDetails ? [column("Loan/Lease No.", 24), column("Engagement File Reference", 28), column("Details tab", 40), amount("Asset NBV", true)] : [])),
        lead.debtRows.map((r, i) => [
          ...r.slice(0, 3),
          reportDate(String(r[3])),
          ...r.slice(4),
          debts[i].ref,
          ...(includeDetails ? ["", "", "", ""] : []),
        ]),
        "Total debt",
        includeDetails,
      ) + 1;
    for (const r of lead.debtBreakdownRows) {
      ws.mergeCells(row, 1, row, 5);
      const c = ws.getCell(row, 1);
      c.value = r[0];
      c.alignment = { wrapText: true };
      wrap(ws, row, String(r[0]), 100);
      ws.getCell(row, 6).value = r[5];
      ws.getCell(row, 6).numFmt = moneyFormat;
      row++;
    }
    for (const note of lead.debtNotes) {
      ws.mergeCells(row, 1, row, 9);
      const c = ws.getCell(row, 1);
      c.value = note;
      c.font = { ...font, italic: true, color: { argb: "FF963B22" } };
      c.alignment = { wrapText: true };
      wrap(ws, row, note, 150);
      row++;
    }
    row++;
  }
  if (lead.operatingRows.length) {
    heading(ws, row++, 7, "Operating Leases", true);
    operatingStart = row + 1;
    reportTable(
      ws,
      "OperatingLead",
      row,
      OP_LEAD_HEAD.map((h, i) =>
        i < 2 ? column(h, i === 0 ? 41 : 38) : amount(h, i === 3 || i === 5),
      ).concat(column("Ref.", 10), ...(includeDetails ? [column("Loan/Lease No.", 24), column("Engagement File Reference", 28), column("Details tab", 40), amount("Asset NBV")] : [])),
      lead.operatingRows.map((r, i) => [...r, leases[i].ref, ...(includeDetails ? ["", "", "", "Not applicable"] : [])]),
      "Total operating leases",
    );
  }
  if (includeDetails) {
    for (const [i, summary] of buildFileRepaymentSummaries(input, excelNumbers).entries()) {
      const s = wb.addWorksheet(summary.typeLabel === "Loan Repayment Summary" ? "Loan Repayment Summary" : "Capital Lease Summary");
      detailSheet(s, summary, workpapers.length + i, true);
      backToLeadSheet(s, Math.max(2, ...summary.sections.map(section => section.head.length)) + 1);
    }
    const supports: SummarySupport[] = [];
    let debtIndex = 0, operatingIndex = 0;
    annual.forEach((item, i) => {
      const wp = item.workpaper;
      const detail = wb.addWorksheet(tabName(i, item.priorOnly ? "Prior Detail" : "Detail", wp.loanName));
      const end = detailSheet(detail, wp, i);
      backToLeadSheet(detail, Math.max(2, ...wp.sections.map(section => section.head.length)) + 1);
      let sched: Worksheet | undefined;
      if (wp.schedule?.length) {
        sched = wb.addWorksheet(tabName(i, item.priorOnly ? "Prior Sched" : "Schedule", wp.loanName));
        scheduleTable(sched, `Schedule_${i + 1}`, 5, wp.schedule, "package");
        paymentHelperColumns(sched, wp.schedule);
        workpaperHeader(sched, 6, wp.clientName, wp.fyeLabel);
        heading(sched, 3, 6, `${ref(i)} · ${wp.loanName} — ${wp.typeLabel} Schedule`);
        backToLeadSheet(sched, 9);
      }
      let priorSchedule = item.priorLoan === item.loan ? sched : undefined;
      if (item.priorLoan && !priorSchedule && item.priorLoan.startDate &&
          !(Number(item.priorLoan.interestRate) === 0 && !item.priorLoan.isCapitalLease && item.priorLoan.termMonths != null && item.priorLoan.monthlyPayment != null)) {
        const rows = calculateBookedSchedule({ ...item.priorLoan, startDate: item.priorLoan.startDate }).schedule;
        if (rows.length) {
          priorSchedule = wb.addWorksheet(tabName(i, "Comparative", wp.loanName));
          scheduleTable(priorSchedule, `PriorSchedule_${i + 1}`, 5, rows, "package");
          paymentHelperColumns(priorSchedule, rows);
          workpaperHeader(priorSchedule, 6, wp.clientName, item.priorEnd);
          heading(priorSchedule, 3, 6, `${ref(i)} · Prior Year-End File Payment Support`);
          backToLeadSheet(priorSchedule, 9);
        }
      }
      const operating = wp.typeLabel === "Operating Lease";
      const debt = !item.priorOnly && !operating ? lead.debtRows[debtIndex] : undefined;
      const support = writeSummarySupport(detail, end + 1, item, input.fiscalYearEnd, item.priorOnly ? undefined : sched, priorSchedule,
        debt?.map((value, index) => index === 3 ? reportDate(String(value)) : value));
      supports.push(support);
      if (item.priorOnly) return;
      const leadRow = operating ? operatingStart + operatingIndex++ : debtStart + debtIndex++;
      if (!operating) {
        for (const [col, key] of [[2, "type"], [3, "rate"], [4, "maturity"], [5, "balance"], [6, "current"], [7, "longTerm"], [8, "expense"]] as const)
          ws.getCell(leadRow, col).value = sourceFormula(detail, support.cells[key]);
      }
      for (const [col, key] of [[1, "name"], [operating ? 8 : 10, "agreement"], [operating ? 9 : 11, "reference"], [operating ? 11 : 13, "CurrentNbv"]] as const)
        ws.getCell(leadRow, col).value = sourceFormula(detail, support.cells[key]);
      ws.getCell(leadRow, operating ? 11 : 13).numFmt = moneyFormat;
      const link = ws.getCell(leadRow, operating ? 10 : 12);
      link.value = worksheetLink(detail.name);
      link.font = { ...font, color: { argb: "FF0563C1" }, underline: true };
    });
    // Cache formula-backed totals as well as asking Excel to recalculate.
    for (const col of [5, 6, 7, 8, 13]) {
      if (!debtStart) break;
      const sum = Array.from({ length: debtIndex }, (_, index) => ws.getCell(debtStart + index, col).value)
        .reduce<number>((total, value) => total + (value && typeof value === "object" && "result" in value && typeof value.result === "number" ? value.result : 0), 0);
      const cell = ws.getCell(debtStart + debtIndex, col);
      cell.value = { formula: `SUBTOTAL(109,DebtLead[${col === 13 ? "Asset NBV" : DEBT_LEAD_HEAD[col - 1]}])`, result: sum };
    }
    annualSummarySheet(wb, supports, input.clientName, input.fiscalYearEnd);
    if (debtStart) ws.getCell(debtStart + debtIndex, 13).value = sourceFormula(wb.getWorksheet("Annual Summary")!, `F${6 + supports.length}`);
    ws.getCell(1, 14).value = worksheetLink("Annual Summary", "Go to Annual Summary");
    ws.getColumn(14).width = 30;
    ws.views = [{ state: "frozen", xSplit: 2, ySplit: 5 }];
    ws.pageSetup.orientation = "landscape";
  }
  if (includeDetails && input.reconciliation) {
    const state = input.reconciliation, model = buildReconciliation(state.loans, state.fiscalYearEnd, state.rows);
    const sheet = wb.addWorksheet("Reconciliation");
    workpaperHeader(sheet, 7, state.clientName, state.fiscalYearEnd);
    heading(sheet, 3, 7, `Lead Sheet Reconciliation — ${state.reviewStatus}`);
    const byKey = new Map(state.rows.map(r => [r.key, r]));
    const orphanInputs = state.rows.filter(entered => !model.rows.some(row => row.key === entered.key));
    reportTable(sheet, "ReconciliationBalances", 5,
      [column("Population / lender / balance", 65), column("Account", 35), amount("Engagement"), amount("Application"), amount("Difference"), column("Treatment", 28), column("Source / explanation", 70)],
      [...model.rows.map(row => {
        const entered = byKey.get(row.key);
        return [`${row.population} / ${row.lender} / ${row.label}`, `${entered?.accountNumber ?? ""} ${entered?.accountName ?? ""}`.trim(),
          entered?.amount ?? null, row.amount, null, entered?.treatment ?? row.suggestedTreatment,
          [entered?.sourceReference, entered?.explanation, row.issue].filter(Boolean).join("; ")];
      }), ...orphanInputs.map(entered => [
        `Outside current supported population: ${entered.key}`, `${entered.accountNumber} ${entered.accountName}`.trim(),
        entered.amount, null, null, entered.treatment, [entered.sourceReference, entered.explanation].filter(Boolean).join("; "),
      ])], "Total");
    model.rows.forEach((row, index) => {
      const r = index + 6, difference = reconciliationDifference(row, byKey.get(row.key));
      sheet.getCell(r, 5).value = { formula: `IF(OR(C${r}="",D${r}=""),"",ROUND(D${r}-C${r},2))`, result: difference == null ? "" : difference };
    });
    let r = model.rows.length + orphanInputs.length + 9;
    sheet.mergeCells(r, 1, r, 7); sheet.getCell(r++, 1).value = RECONCILIATION_SIGN_CONVENTION;
    sheet.mergeCells(r, 1, r, 7); sheet.getCell(r++, 1).value = `Context ${state.contextFingerprint}. Scope: ${state.scopeExplanation || "Not documented"}`;
    sheet.getRow(r - 1).alignment = { wrapText: true };
    r += 2;
    const sections = reconciliationWorkpaperSections(state, excelNumbers).slice(1);
    detailSheet(wb.addWorksheet("Reconciliation Entries"), { loanName: "Reconciliation", typeLabel: "Reconciliation entries and review evidence", clientName: state.clientName, fyeLabel: state.fiscalYearEnd, sections, schedule: null }, 0, true);
    for (const s of [sheet, wb.getWorksheet("Reconciliation Entries")!]) backToLeadSheet(s, 8);
    ws.getCell(2, 14).value = worksheetLink(sheet.name, "Go to Reconciliation");
  }
  return wb;
}
