import { format, parseISO, subYears } from "date-fns";
import { depreciationSchedule, depreciationIssues, selectedAssetPolicy, leaseAssetAmortizationYears, type AssetPolicyAdoption, type DepreciationPolicy, type DepreciationYear } from "@workspace/amortization";
import { capitalLeaseAssetRows, effectiveLeaseBuyout, hydrateLinkedAgreementPredecessors, type BookedScheduleInput, type CollateralFields } from "./aspe-utils";
import { getFiscalYear, getFyEndParts } from "./fiscal";

export type AssetInput = CollateralFields & Omit<Partial<BookedScheduleInput>, "startDate"> & {
  startDate?: string | null; assetDescription?: string | null; assetPolicyAdoptions?: AssetPolicyAdoption[] | null;
  comparativeAsset?: AssetInput | null; comparativeYearEnd?: string; rolledFromId?: string | null;
};
export interface AssetSupport {
  cost: number | null;
  landCost: number | null;
  nbv: number | null;
  priorNbv: number | null;
  /** Owned assets retain ordinary NBV above but leave leased-NBV reporting at buyout. */
  reportingNbv: number | null;
  priorReportingNbv: number | null;
  leasedNbvEligible: boolean;
  accumulated: number | null;
  depreciation: number | null;
  rows: DepreciationYear[];
  issues: string[];
  policyLabel: string;
  assetKey: string | null;
  policyAdjustment: number | null;
}
const numberOrNull = (v: unknown) => v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);
export const conventionLabels = {
  months_including_in_service: "Month-based proration (in-service month included)",
  actual_days: "Actual days in the first fiscal year",
  half_year: "Half-year in the first fiscal year",
  full_year: "Full year in the first fiscal year",
};
/** Prior balances follow explicit Year-End File and agreement lineage, never names/dates. */
export function withAssetComparative<T extends AssetInput & { id: string }>(
  loan: T,
  priorYear?: { fiscalYearEnd: string; loans: (AssetInput & { id: string })[] },
): T {
  if (!priorYear) return loan;
  const candidates = hydrateLinkedAgreementPredecessors(priorYear.loans, priorYear.loans);
  const prior = candidates.find(p => p.id === loan.rolledFromId) ??
    (!loan.rolledFromId && loan.predecessorAgreementId ? candidates.find(p => p.id === loan.predecessorAgreementId) : null);
  return { ...loan, comparativeYearEnd: priorYear.fiscalYearEnd, comparativeAsset: prior ?? null };
}
export function reviewAssetNbv(assets: Array<AssetInput | null>, yearEnd: string) {
  const seen = new Map<string, string>(), included: number[] = [];
  const issues: { index: number; reason: string }[] = [];
  let value = 0;
  for (const [index, loan] of assets.entries()) {
    if (!loan || (!loan.isCapitalLease && !loan.collateralType)) continue;
    // An explicitly bought-out asset is outside this population, not missing evidence.
    if (effectiveLeaseBuyout(loan, yearEnd)) continue;
    const a = assetSupport(loan, yearEnd);
    if (a.reportingNbv == null) {
      issues.push({ index, reason: `NBV calculation unavailable: ${a.issues.join("; ") || "review asset inputs"}` });
      continue;
    }
    if (!a.assetKey) {
      issues.push({ index, reason: "Missing asset key. Review the agreement's Depreciation Policy / Asset key." });
      continue;
    }
    const signature = JSON.stringify([!!loan.isCapitalLease, a.cost, a.landCost, a.nbv, a.accumulated, a.depreciation]);
    if (seen.has(a.assetKey)) {
      if (seen.get(a.assetKey) !== signature)
        issues.push({ index, reason: `Asset key "${a.assetKey}" has conflicting asset amounts or policies. Review all agreements with this key.` });
      continue;
    }
    seen.set(a.assetKey, signature); included.push(index); value += a.reportingNbv;
  }
  return issues.length ? { value: null, included: [] as number[], issues } : { value, included, issues };
}
export function aggregateAssetNbv(assets: Array<AssetInput | null>, yearEnd: string) {
  const { value, included } = reviewAssetNbv(assets, yearEnd);
  return { value, included };
}
function atDate(loan: AssetInput, yearEnd: string): Omit<AssetSupport, "priorNbv" | "priorReportingNbv" | "policyAdjustment"> {
  if (loan.predecessorAgreement && loan.modificationAssessment?.status === "confirmed" &&
      loan.modificationEffectiveDate && yearEnd < loan.modificationEffectiveDate) {
    return atDate(loan.predecessorAgreement, yearEnd);
  }
  const end = parseISO(yearEnd), { month, day } = getFyEndParts(yearEnd), fy = getFiscalYear(end, month, day);
  const p = selectedAssetPolicy(loan.assetPolicyAdoptions, yearEnd);
  const capital = !!loan.isCapitalLease;
  const landOnly = !capital && loan.collateralType === "land";
  const landAndBuilding = !capital && loan.collateralType === "land_and_building";
  const cost = p?.cost ?? numberOrNull(capital ? loan.assetCost : landOnly ? 0 : loan.collateralDepreciableCost);
  const landCost = p?.landCost ?? (landOnly || landAndBuilding ? numberOrNull(loan.collateralLandCost) : 0);
  const date = p?.inServiceDate ?? (capital ? loan.startDate : loan.collateralInServiceDate) ?? null;
  const policy: DepreciationPolicy = p ?? {
    method: capital ? "straight_line" : loan.collateralMethod as DepreciationPolicy["method"],
    usefulLifeYears: capital ? leaseAssetAmortizationYears(loan) : loan.collateralUsefulLifeYears ?? null,
    decliningRate: numberOrNull(loan.collateralDecliningRate),
    salvage: capital ? 0 : numberOrNull(loan.collateralSalvageValue) ?? 0,
    convention: "months_including_in_service",
  };
  const issues = landOnly ? [] : depreciationIssues(cost, date, policy);
  if (!capital && !loan.collateralType) issues.push("No collateral asset is recorded.");
  if ((landOnly || landAndBuilding) && (landCost == null || landCost < 0)) issues.push("Enter the separately supported land cost.");
  const label = p ? `Adopted v${p.version} for ${p.effectiveYearEnd}: ${p.method === "straight_line" ? `straight-line over ${p.usefulLifeYears} years` : `declining balance ${p.decliningRate}%`}; ${conventionLabels[p.convention]}. Source: ${p.sourceReference}` :
    `Legacy policy retained: ${capital || policy.method === "straight_line" ? `straight-line over ${policy.usefulLifeYears ?? "missing"} years` : `declining balance ${policy.decliningRate ?? "missing"}%`}; ${conventionLabels.months_including_in_service}. Not a tax half-year convention.`;
  let rows = issues.length || landOnly ? [] : depreciationSchedule(cost!, date!, policy, month, day, !p);
  let changedCost: number | null = null;
  if (capital && loan.leaseChanges?.some(c => c.effectiveDate <= yearEnd) && !issues.length) {
    try {
      const changed = capitalLeaseAssetRows({ ...loan, fiscalYearEnd: yearEnd, assetPolicyAdoptions: loan.assetPolicyAdoptions?.filter(p => p.effectiveYearEnd <= yearEnd), leaseChanges: loan.leaseChanges.filter(c => c.effectiveDate <= yearEnd) } as BookedScheduleInput, month, day);
      rows = changed;
      const last = changed.filter(r => r.fiscalYear <= fy).at(-1);
      changedCost = last ? last.closingNbv + last.accumulated : cost;
    } catch (e) { issues.push(e instanceof Error ? e.message : "Changed asset calculation is unavailable."); }
  }
  const current = rows.filter(r => r.fiscalYear <= fy).at(-1);
  const beforeStart = date ? end < parseISO(date) : false;
  const nbv = issues.length ? null : landOnly ? landCost : beforeStart && capital ? 0 : (current?.closingNbv ?? cost!) + (landCost ?? 0);
  const leasedNbvEligible = capital && !effectiveLeaseBuyout(loan, yearEnd);
  return {
    cost: issues.length ? cost : changedCost ?? cost, landCost, nbv, accumulated: issues.length ? null : current?.accumulated ?? 0,
    reportingNbv: capital && !leasedNbvEligible ? 0 : nbv, leasedNbvEligible,
    depreciation: issues.length ? null : rows.find(r => r.fiscalYear === fy)?.depreciation ?? 0,
    rows, issues, policyLabel: label, assetKey: p?.assetKey.trim() ?? null,
  };
}
/** All screens and workpapers use this result; zero is supported, null is incomplete. */
export function assetSupport(loan: AssetInput, yearEnd: string): AssetSupport {
  if (loan.predecessorAgreement && loan.modificationAssessment?.status === "confirmed" &&
      loan.modificationEffectiveDate && yearEnd < loan.modificationEffectiveDate) {
    return assetSupport(loan.predecessorAgreement, yearEnd);
  }
  const current = atDate(loan, yearEnd);
  const priorEnd = format(subYears(parseISO(yearEnd), 1), "yyyy-MM-dd");
  const prior = loan.comparativeYearEnd
    ? loan.comparativeAsset ? atDate(loan.comparativeAsset, loan.comparativeYearEnd) : { nbv: loan.startDate && loan.startDate > loan.comparativeYearEnd && !loan.rolledFromId ? 0 : null, reportingNbv: loan.startDate && loan.startDate > loan.comparativeYearEnd && !loan.rolledFromId ? 0 : null }
    : loan.rolledFromId ? { nbv: null, reportingNbv: null } : atDate(loan, priorEnd);
  const p = selectedAssetPolicy(loan.assetPolicyAdoptions, yearEnd);
  const legacyCurrent = p?.effectiveYearEnd === yearEnd ? atDate({ ...loan, assetPolicyAdoptions: loan.assetPolicyAdoptions?.filter(a => a.version !== p.version) }, yearEnd) : null;
  return { ...current, priorNbv: prior.nbv, priorReportingNbv: prior.reportingNbv, policyAdjustment: legacyCurrent?.nbv != null && current.nbv != null ? current.nbv - legacyCurrent.nbv : p?.effectiveYearEnd === yearEnd ? null : 0 };
}
