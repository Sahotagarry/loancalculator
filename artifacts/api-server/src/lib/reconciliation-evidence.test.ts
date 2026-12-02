import { describe, expect, it } from "vitest";
import { evidenceFingerprint, reconciliationReviewStatus, reconciliationInputIssues } from "./reconciliation-evidence";
import { SaveReconciliationBody } from "@workspace/api-zod";
describe("immutable reconciliation evidence", () => {
  const inputs = { rows: [{ key: "loans|Lender|current", amount: 0, accountNumber: "2000", accountName: "Loan", sourceReference: "LL", explanation: "", treatment: "balance_reclassification" }], scopeExplanation: "Supported population" };
  it("keeps blanks distinct from zero and canonicalizes object keys", () => {
    expect(evidenceFingerprint(inputs)).toBe(evidenceFingerprint({ scopeExplanation: inputs.scopeExplanation, rows: inputs.rows.map(r => ({ ...r })) }));
    expect(evidenceFingerprint(inputs)).not.toBe(evidenceFingerprint({ ...inputs, rows: [{ ...inputs.rows[0], amount: null }] }));
    expect(SaveReconciliationBody.safeParse({ ...inputs, version: 0, contextFingerprint: "context" }).success).toBe(true);
    expect(SaveReconciliationBody.safeParse({ ...inputs, version: 0, contextFingerprint: "context", rows: [{ ...inputs.rows[0], amount: "0" }] }).success).toBe(false);
    expect(reconciliationInputIssues({ ...inputs, version: 0, contextFingerprint: "context", rows: [{ ...inputs.rows[0], amount: Infinity }] } as never, false)).toContain("Enter finite engagement amounts or leave them blank.");
  });
  it("requires a new review after input, contract, policy, event, comparative or period changes", () => {
    const source = { version: "calc-1", loans: [{ contract: 1, policy: 1, events: 1 }], priorYear: { fileId: "prior", loans: [] }, yearEnd: "2025-12-31" };
    const context = evidenceFingerprint(source), review = { contextFingerprint: context, inputFingerprint: evidenceFingerprint(inputs) };
    expect(reconciliationReviewStatus(undefined, context, inputs)).toBe("unreviewed");
    expect(reconciliationReviewStatus(review, context, inputs)).toBe("current");
    for (const changed of [
      { ...source, yearEnd: "2026-12-31" }, { ...source, loans: [{ contract: 2, policy: 1, events: 1 }] },
      { ...source, loans: [{ contract: 1, policy: 2, events: 1 }] }, { ...source, loans: [{ contract: 1, policy: 1, events: 2 }] },
      { ...source, priorYear: { fileId: "prior", loans: ["changed"] } },
    ]) expect(reconciliationReviewStatus(review, evidenceFingerprint(changed), inputs)).toBe("stale");
    expect(reconciliationReviewStatus(review, context, { ...inputs, scopeExplanation: "Changed" })).toBe("stale");
  });
});
