import { addYears, isAfter } from "date-fns";
import type { AmortizationRow } from "@workspace/amortization";

/**
 * Scheduled current principal, before covenant-driven reclassification.
 * A residual is due at maturity even without explicit ending-term metadata;
 * it remains payable after maturity until the schedule records settlement.
 */
export function currentDebtPortion(
  schedule: readonly Pick<AmortizationRow, "date" | "principal" | "balance">[],
  reportYearEnd: Date,
  balanceAtYearEnd: number,
): number {
  const last = schedule.at(-1);
  if (last && !isAfter(last.date, reportYearEnd) && last.balance > 0.01) return balanceAtYearEnd;
  const nextYearEnd = addYears(reportYearEnd, 1);
  let current = schedule
    .filter(row => isAfter(row.date, reportYearEnd) && !isAfter(row.date, nextYearEnd))
    .reduce((sum, row) => sum + row.principal, 0);
  if (last && isAfter(last.date, reportYearEnd) && !isAfter(last.date, nextYearEnd) && last.balance > 0.01) {
    current += last.balance;
  }
  return current;
}
