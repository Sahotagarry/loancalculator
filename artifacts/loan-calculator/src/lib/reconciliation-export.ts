import type { Loan, ReconciliationState } from "@workspace/api-client-react";
import { getReconciliation } from "@workspace/api-client-react";
import { saveAs } from "file-saver";
import { newBook, workpaperHeader, heading, column, amount, reportTable, moneyFormat } from "./excel-report-style";
import { reconciliationWorkpaperSections, excelNumbers } from "./workpaper-export";
import { PrintReport } from "./print-report";
import { buildReconciliation, reconciliationDifference } from "./reconciliation";

export async function reconciliationForExport(fileId: string, loans: Pick<Loan, "id" | "currentRevisionHash" | "leaseChangeVersion" | "assetPolicyAdoptions" | "activeEventSetHash">[], yearEnd?: string) {
  const state = await getReconciliation(fileId);
  const signature = (l: typeof loans[number]) => JSON.stringify([l.currentRevisionHash, l.leaseChangeVersion ?? 0, l.assetPolicyAdoptions ?? [], l.activeEventSetHash],
    (_key, value) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value);
  const current = state.loans.filter(l => l.fileId === fileId);
  if ((yearEnd && state.fiscalYearEnd !== yearEnd) || current.length !== loans.length || current.some(l => signature(l) !== signature(loans.find(x => x.id === l.id) ?? { id: "" }))) {
    throw new Error("The agreements or asset policies changed. Reload the Year-End File before exporting matching workpapers.");
  }
  return state;
}
export function buildReconciliationWorkbook(state: ReconciliationState) {
  const wb = newBook(), sections = reconciliationWorkpaperSections(state, excelNumbers);
  for (const [index, section] of sections.entries()) {
    const ws = wb.addWorksheet(["Reconciliation", "Proposed Entries", "Review History"][index]);
    const n = section.head.length;
    workpaperHeader(ws, n, state.clientName, state.fiscalYearEnd);
    heading(ws, 3, n, section.title);
    reportTable(ws, `Recon_${index + 1}`, 5, section.head.map((h, i) => index === 0 && [2, 3, 4].includes(i) || index === 1 && i >= 2 ? amount(h, index === 1) : column(h, i === 0 ? 60 : 36)), section.rows, "Total");
    if (index === 0) {
      const model = buildReconciliation(state.loans, state.fiscalYearEnd, state.rows), byKey = new Map(state.rows.map(r => [r.key, r]));
      model.rows.forEach((row, i) => {
        const r = i + 6, delta = reconciliationDifference(row, byKey.get(row.key));
        ws.getCell(r, 5).value = { formula: `IF(OR(C${r}="",D${r}=""),"",ROUND(D${r}-C${r},2))`, result: delta == null ? "" : delta };
        ws.getCell(r, 5).numFmt = moneyFormat;
      });
    }
    let row = section.rows.length + 9;
    for (const note of section.notes ?? []) {
      ws.mergeCells(row, 1, row, n); ws.getCell(row, 1).value = note;
      ws.getCell(row, 1).alignment = { wrapText: true, vertical: "top" }; ws.getRow(row).height = 45; row++;
    }
    ws.pageSetup.orientation = "landscape";
  }
  return wb;
}
export async function exportReconciliationXlsx(state: ReconciliationState) {
  const buffer = await buildReconciliationWorkbook(state).xlsx.writeBuffer();
  saveAs(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `Lead Sheet Reconciliation - ${state.fiscalYearEnd}.xlsx`);
}
export function renderReconciliationPdf(state: ReconciliationState) {
  const report = new PrintReport({ title: "Lead Sheet Reconciliation", subject: state.clientName, clientName: state.clientName, period: `Year ended ${state.fiscalYearEnd}` }, "landscape");
  for (const s of reconciliationWorkpaperSections(state)) {
    report.table({ title: s.title, head: s.head, rows: s.rows });
    s.notes?.forEach(note => report.paragraph(note, 9));
  }
  return report.finish();
}
export function exportReconciliationPdf(state: ReconciliationState) {
  renderReconciliationPdf(state).save(`Lead Sheet Reconciliation - ${state.fiscalYearEnd}.pdf`);
}
