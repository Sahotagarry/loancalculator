/** Versioned book depreciation, not tax/CCA. Money is rounded only for presentation. */
export interface DepreciationPolicy {
  method: "straight_line" | "declining_balance";
  usefulLifeYears: number | null;
  decliningRate: number | null;
  salvage: number;
  convention: "months_including_in_service" | "actual_days" | "half_year" | "full_year";
}
export interface AssetPolicyAdoption extends DepreciationPolicy {
  version: number;
  effectiveYearEnd: string;
  inServiceDate: string;
  cost: number;
  landCost: number;
  assetKey: string;
  sourceReference: string;
  rationale: string;
  adoptedAt: string;
  adoptedBy: string;
  clientPolicyVersion?: number | null;
}
export interface DepreciationYear {
  fiscalYear: number;
  openingNbv: number;
  depreciation: number;
  accumulated: number;
  closingNbv: number;
}
export function selectedAssetPolicy(adoptions: readonly AssetPolicyAdoption[] | null | undefined, yearEnd: string): AssetPolicyAdoption | null {
  return [...(adoptions ?? [])].filter(p => p.effectiveYearEnd <= yearEnd)
    .sort((a, b) => b.effectiveYearEnd.localeCompare(a.effectiveYearEnd) || b.version - a.version)[0] ?? null;
}
const validDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  Number.isFinite(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
export function depreciationIssues(cost: number | null, date: string | null, policy: DepreciationPolicy): string[] {
  const issues: string[] = [];
  if (cost == null || !Number.isFinite(cost) || cost < 0) issues.push("Enter the asset cost, not its financing balance.");
  if (!date || !validDate(date)) issues.push("Enter a valid in-service date.");
  if (!Number.isFinite(policy.salvage) || policy.salvage < 0 || (cost != null && policy.salvage > cost)) issues.push("Salvage must be between zero and cost.");
  if (!["months_including_in_service", "actual_days", "half_year", "full_year"].includes(policy.convention)) issues.push("Select a supported first-year convention.");
  if (policy.method === "straight_line") {
    if (!(policy.usefulLifeYears != null && Number.isFinite(policy.usefulLifeYears) && policy.usefulLifeYears > 0 && policy.usefulLifeYears <= 200)) issues.push("Enter the supported depreciation period in years.");
  } else if (policy.method === "declining_balance") {
    if (!(policy.decliningRate != null && Number.isFinite(policy.decliningRate) && policy.decliningRate > 0 && policy.decliningRate <= 100)) issues.push("Enter a declining-balance rate greater than zero and at most 100%.");
  } else issues.push("Select straight-line or declining balance.");
  return issues;
}
const fiscalEnd = (year: number, month: number, day: number) =>
  new Date(Date.UTC(year, month, Math.min(day, new Date(Date.UTC(year, month + 1, 0)).getUTCDate())));
export function depreciationSchedule(cost: number, date: string, policy: DepreciationPolicy, month: number, day: number, legacyCalendarOverflow = false): DepreciationYear[] {
  if (depreciationIssues(cost, date, policy).length || month < 0 || month > 11 || day < 1 || day > 31) return [];
  const start = new Date(`${date}T00:00:00Z`);
  let firstYear = start.getUTCFullYear();
  // Legacy month-based outputs used JS's overflowing calendar (e.g. Feb 29
  // in a non-leap acquisition year became March 1). Retain that basis until
  // an explicit policy adoption, rather than rewriting historical support.
  if (legacyCalendarOverflow ? start.getUTCMonth() > month || (start.getUTCMonth() === month && start.getUTCDate() > day) : start > fiscalEnd(firstYear, month, day)) firstYear++;
  const firstEnd = legacyCalendarOverflow ? new Date(Date.UTC(firstYear, month, day)) : fiscalEnd(firstYear, month, day);
  const priorEnd = fiscalEnd(firstYear - 1, month, day);
  const months = Math.min(12, Math.max(0, (firstEnd.getUTCFullYear() - start.getUTCFullYear()) * 12 + firstEnd.getUTCMonth() - start.getUTCMonth() + 1));
  const firstFraction = policy.convention === "half_year" ? 0.5 : policy.convention === "full_year" ? 1 :
    policy.convention === "actual_days" ? Math.min(1, (firstEnd.getTime() - start.getTime() + 86400000) / (firstEnd.getTime() - priorEnd.getTime())) : months / 12;
  let nbv = cost;
  const rows: DepreciationYear[] = [];
  for (let i = 0; i < 500; i++) {
    const opening = nbv, fraction = i === 0 ? firstFraction : 1;
    const base = policy.method === "declining_balance" ? nbv * policy.decliningRate! / 100 : (cost - policy.salvage) / policy.usefulLifeYears!;
    const dep = Math.max(0, Math.min(nbv - policy.salvage, base * fraction));
    nbv -= dep;
    rows.push({ fiscalYear: firstYear + i, openingNbv: opening, depreciation: dep, accumulated: cost - nbv, closingNbv: nbv });
    if (nbv - policy.salvage <= 0.00000001) break;
  }
  return rows;
}
