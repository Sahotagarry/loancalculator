import { createHash } from "node:crypto";
import type { ReconciliationInput } from "@workspace/api-zod";

/** Stable key order, including nested JSON policies/events, independent of DB projection order. */
export function evidenceFingerprint(value: unknown): string {
  const canonical = (v: unknown): unknown => {
    if (v instanceof Date) return v.toISOString();
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, canonical(x)]));
    return v;
  };
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
export const RECONCILIATION_CALCULATION_VERSION = "book-depreciation-and-reconciliation-5";
export function reconciliationInputIssues(data: ReconciliationInput, confirm: boolean): string[] {
  const issues: string[] = [], keys = new Set<string>();
  for (const row of data.rows) {
    if (keys.has(row.key)) issues.push("Duplicate reconciliation rows are not allowed.");
    keys.add(row.key);
    if (row.amount != null && (!Number.isFinite(row.amount) || Math.abs(row.amount) > 1e14)) issues.push("Enter finite engagement amounts or leave them blank.");
    if (confirm && row.amount != null && [row.accountNumber, row.accountName, row.sourceReference].some(v => !v.trim())) issues.push("Each entered amount needs an account number, account name and source reference before confirmation.");
    if (confirm && row.amount != null && ["unresolved", "scope_difference", "already_recorded"].includes(row.treatment) && !row.explanation.trim()) issues.push("Explain unresolved, scope-difference or already-recorded treatments before confirmation.");
  }
  if (confirm && !data.rows.some(r => r.amount != null)) issues.push("Enter at least one applicable engagement balance before confirmation.");
  return [...new Set(issues)];
}
export function reconciliationReviewStatus(
  latest: { contextFingerprint: string; inputFingerprint: string } | undefined,
  contextFingerprint: string,
  inputs: unknown,
): "unreviewed" | "current" | "stale" {
  if (!latest) return "unreviewed";
  return latest.contextFingerprint === contextFingerprint && latest.inputFingerprint === evidenceFingerprint(inputs) ? "current" : "stale";
}
