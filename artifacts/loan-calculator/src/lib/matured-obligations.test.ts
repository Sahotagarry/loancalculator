import { describe, expect, it } from "vitest";
import { parseISO } from "date-fns";
import { buildFileSummary, buildLoanSummary, calculateBookedSchedule, type LoanSummary } from "./aspe-utils";
import { buildReconciliation } from "./reconciliation";
import type { Loan } from "@workspace/api-client-react";
import { currentDebtPortion } from "./debt-classification";
import { buildFileWorkbook } from "./file-report-workbook";
import * as XLSX from "xlsx";

const base = { id: "matured-obligation", fileId: "file", name: "Unpaid balloon",
  principal: 36000, interestRate: 0, amortizationYears: 3, termYears: 1,
  startDate: "2024-01-01", firstPaymentDate: "2024-02-01", paymentTiming: "end" as const,
  paymentFrequency: "monthly", paymentOverride: 1000 };

describe("unpaid matured obligations", () => {
  it.each([true, false])("keeps overdue debt current without ending metadata (capital lease: %s)", (isCapitalLease) => {
    const loan = { ...base, isCapitalLease };
    for (const yearEnd of ["2025-01-01", "2025-03-31", "2026-03-31"]) {
      const summary = buildLoanSummary(loan, parseISO(yearEnd), yearEnd) as LoanSummary;
      expect(summary.balanceAtYearEnd).toBe(24000);
      expect(summary.currentPortion).toBe(24000);
      expect(summary.longTermPortion).toBe(0);
      expect(summary.scheduledWithinOneYear).toBe(24000);
      expect(currentDebtPortion(calculateBookedSchedule(loan).schedule, parseISO(yearEnd), summary.balanceAtYearEnd))
        .toBe(summary.currentPortion);
      const file = buildFileSummary([loan], yearEnd);
      expect(file.capitalLeases.length + file.loans.length).toBe(1);
      const consolidated = [...file.capitalLeases, ...file.loans][0];
      expect(consolidated.currentPortion).toBe(24000);
      expect(consolidated.longTermPortion).toBe(0);
      const recon = buildReconciliation([loan as Loan], yearEnd, []);
      expect(recon.rows.find(row => row.metric === "current")?.amount).toBe(-24000);
      expect(recon.rows.find(row => row.metric === "long_term")?.amount).toBe(0);
    }
    // Classification is not payment, settlement or a change to the saved schedule.
    const schedule = calculateBookedSchedule(loan).schedule;
    expect(schedule.at(-1)!.balance).toBe(24000);
    expect(schedule.reduce((sum, row) => sum + row.payment, 0)).toBe(12000);
  });

  it("includes a future balloon when due within one year, but not before", () => {
    const loan = { ...base, isCapitalLease: true };
    const before = buildLoanSummary(loan, parseISO("2023-12-31"), "2023-12-31") as LoanSummary;
    expect(before.currentPortion).toBe(11000);
    expect(before.longTermPortion).toBe(25000);
    const within = buildLoanSummary(loan, parseISO("2024-03-31"), "2024-03-31") as LoanSummary;
    expect(within.currentPortion).toBe(within.balanceAtYearEnd);
    expect(within.longTermPortion).toBe(0);
  });

  it("does not create an obligation once the scheduled balance is nil", () => {
    const loan = { ...base, isCapitalLease: true, amortizationYears: 1, paymentOverride: 3000 };
    const summary = buildLoanSummary(loan, parseISO("2025-03-31"), "2025-03-31") as LoanSummary;
    expect(summary.balanceAtYearEnd).toBe(0);
    expect(summary.currentPortion).toBe(0);
    expect(summary.longTermPortion).toBe(0);
  });

  it.each([true, false])("exports the matured liability as current (capital lease: %s)", async (isCapitalLease) => {
    const workbook = buildFileWorkbook({
      clientName: "Synthetic maturity regression", fiscalYearEnd: "2025-03-31",
      loans: [{ ...base, isCapitalLease }],
    }, true)!;
    const serialized = XLSX.read(await workbook.xlsx.writeBuffer(), { type: "buffer", cellFormula: true });
    const lead = serialized.Sheets["Lead Sheet"];
    expect(lead.E6.v).toBe(24000);
    expect(lead.F6.v).toBe(24000);
    expect(lead.G6.v).toBe(0);
  });

  it("includes a balloon due on the next non-leap February year end", () => {
    const schedule = [{ date: parseISO("2025-02-28"), balance: 9000, principal: 1000 }];
    expect(currentDebtPortion(schedule, parseISO("2024-02-29"), 10000)).toBe(10000);
    expect(currentDebtPortion(schedule, parseISO("2025-02-28"), 9000)).toBe(9000);
  });
});
