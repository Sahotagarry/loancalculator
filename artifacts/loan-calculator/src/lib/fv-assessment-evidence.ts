export interface ConfirmedFvMeasurement {
  marketRate: number;
  financedAmount: number;
  fairValue: number;
  difference: number;
  absoluteDifference: number;
  basis: "day_one_fixed_contractual_cash_flows";
}

/** Only use the frozen measurement, never today's rate to fill old evidence gaps. */
export function confirmedFvMeasurement(evidence: Record<string, unknown> | null | undefined): ConfirmedFvMeasurement | null {
  const value = evidence?.assessment as Partial<ConfirmedFvMeasurement> | null | undefined;
  if (!value || value.basis !== "day_one_fixed_contractual_cash_flows" ||
      ![value.marketRate, value.financedAmount, value.fairValue, value.difference, value.absoluteDifference]
        .every(x => typeof x === "number" && Number.isFinite(x)) ||
      value.marketRate! <= 0 ||
      Math.abs(value.financedAmount! - value.fairValue! - value.difference!) > 0.011 ||
      Math.abs(Math.abs(value.difference!) - value.absoluteDifference!) > 0.011) return null;
  return value as ConfirmedFvMeasurement;
}
