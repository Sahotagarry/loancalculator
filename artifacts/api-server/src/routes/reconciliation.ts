import { Router, type IRouter } from "express";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db, clientsTable, filesTable, loansTable } from "@workspace/db";
import { AdoptAssetPolicyBody, AdoptClientDepreciationPolicyBody, SaveReconciliationBody, GetReconciliationResponse as ReconciliationStateSchema } from "@workspace/api-zod";
import { depreciationIssues, capitalLeaseBaseSchedule, applyLeaseChanges } from "@workspace/amortization";
import { cleanLoan, loadActiveEvents } from "./loans";
import { evidenceFingerprint, reconciliationReviewStatus, reconciliationInputIssues, RECONCILIATION_CALCULATION_VERSION } from "../lib/reconciliation-evidence";
import type { ReconciliationInput, ReconciliationConfirmation, AssetPolicyAdoption, ClientDepreciationPolicy } from "@workspace/api-zod";

const router: IRouter = Router();
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
class EvidenceError extends Error { constructor(message: string, readonly status = 409) { super(message); } }
const idOf = (value: string | string[]) => Array.isArray(value) ? value[0] : value;
const nonblank = (...s: string[]) => s.every(v => v.trim().length > 0);
const author = (req: Express.Request) => req.auth!.displayName || req.auth!.objectId;
interface Saved {
  version: number;
  rows: ReconciliationInput["rows"];
  scopeExplanation: string;
  confirmations: Array<ReconciliationConfirmation & { calculationContext?: unknown }>;
}
async function fileContext(tx: Tx, id: string) {
  const [file] = await tx.select().from(filesTable).where(and(eq(filesTable.id, id), isNull(filesTable.deletedAt))).for("update");
  if (!file) throw new EvidenceError("Year-End File not found", 404);
  const [client] = await tx.select().from(clientsTable).where(and(eq(clientsTable.id, file.clientId), isNull(clientsTable.deletedAt))).for("update");
  if (!client) throw new EvidenceError("Client not found", 404);
  const loans = await tx.select().from(loansTable).where(and(eq(loansTable.fileId, file.id), isNull(loansTable.deletedAt))).orderBy(asc(loansTable.id)).for("update");
  const seen = new Set(loans.map(l => l.id));
  for (let i = 0; i < loans.length; i++) {
    const pid = loans[i].predecessorAgreementId;
    if (!pid || seen.has(pid)) continue;
    const [parent] = await tx.select({ loan: loansTable }).from(loansTable).innerJoin(filesTable, eq(loansTable.fileId, filesTable.id)).where(and(
      eq(loansTable.id, pid), eq(filesTable.clientId, file.clientId), isNull(filesTable.deletedAt), isNull(loansTable.deletedAt),
    ));
    if (!parent) throw new EvidenceError("A linked predecessor is missing or unavailable. Repair the agreement link first.");
    if (loans.length >= 10000) throw new EvidenceError("Agreement lineage exceeds the supported limit.");
    seen.add(pid); loans.push(parent.loan);
  }
  // Events are immutable; the locked loan rows identify the active event sets.
  const events = await loadActiveEvents(loans);
  const population = loans.map(l => cleanLoan(l, events.get(l.id)?.principal, events.get(l.id)?.rates));
  let priorYear: { fiscalYearEnd: string; loans: typeof population } | undefined;
  if (file.rolledFromId) {
    const [priorFile] = await tx.select().from(filesTable).where(and(eq(filesTable.id, file.rolledFromId), eq(filesTable.clientId, file.clientId), isNull(filesTable.deletedAt)));
    if (!priorFile) throw new EvidenceError("The authoritative prior Year-End File is unavailable. Restore or repair its lineage before reconciling.");
    const priorLoans = await tx.select().from(loansTable).where(and(eq(loansTable.fileId, priorFile.id), isNull(loansTable.deletedAt))).orderBy(asc(loansTable.id));
    const seenPrior = new Set(priorLoans.map(l => l.id));
    for (let i = 0; i < priorLoans.length; i++) {
      const pid = priorLoans[i].predecessorAgreementId;
      if (!pid || seenPrior.has(pid)) continue;
      const [parent] = await tx.select({ loan: loansTable }).from(loansTable).innerJoin(filesTable, eq(loansTable.fileId, filesTable.id)).where(and(
        eq(loansTable.id, pid), eq(filesTable.clientId, file.clientId), isNull(filesTable.deletedAt), isNull(loansTable.deletedAt),
      ));
      if (!parent || priorLoans.length >= 10000) throw new EvidenceError("Prior-year predecessor support is unavailable.");
      seenPrior.add(pid); priorLoans.push(parent.loan);
    }
    const priorEvents = await loadActiveEvents(priorLoans);
    priorYear = { fiscalYearEnd: priorFile.fiscalYearEnd, loans: priorLoans.map(l => cleanLoan(l, priorEvents.get(l.id)?.principal, priorEvents.get(l.id)?.rates)) };
  }
  const calculationContext = {
    calculationVersion: RECONCILIATION_CALCULATION_VERSION,
    fileId: file.id, fiscalYearEnd: file.fiscalYearEnd,
    materiality: file.materiality, trivialThreshold: file.trivialThreshold,
    clientPolicies: client.depreciationPolicies,
    loans: population,
    priorYear,
  };
  const saved = (file.reconciliation as unknown as Saved | null) ?? { version: 0, rows: [], scopeExplanation: "", confirmations: [] };
  const contextFingerprint = evidenceFingerprint(calculationContext);
  const state = {
    version: saved.version, rows: saved.rows, scopeExplanation: saved.scopeExplanation,
    confirmations: saved.confirmations.map(({ calculationContext: _, ...confirmation }) => confirmation),
    contextFingerprint,
    reviewStatus: reconciliationReviewStatus(saved.confirmations.at(-1), contextFingerprint, { rows: saved.rows, scopeExplanation: saved.scopeExplanation }),
    fiscalYearEnd: file.fiscalYearEnd, clientName: client.name, loans: population,
    priorYear,
  };
  return { state, saved, calculationContext };
}
function validateRows(data: ReconciliationInput, confirm: boolean) {
  const issues = reconciliationInputIssues(data, confirm);
  if (issues.length) throw new EvidenceError(issues.join(" "), 400);
}
function checkedState(state: Awaited<ReturnType<typeof fileContext>>["state"]) {
  // Validate without serializing Zod's coerced Date objects. Loan date-only
  // strings must retain the same wire format as the existing agreement APIs.
  ReconciliationStateSchema.parse(state);
  return state;
}
router.get("/files/:id/reconciliation", async (req, res): Promise<void> => {
  try {
    const { state } = await db.transaction(tx => fileContext(tx, idOf(req.params.id)));
    res.json(checkedState(state));
  } catch (e) { if (e instanceof EvidenceError) { res.status(e.status).json({ error: e.message }); return; } throw e; }
});
for (const confirm of [false, true]) {
  const path = confirm ? "/files/:id/reconciliation/confirm" : "/files/:id/reconciliation";
  router[confirm ? "post" : "put"](path, async (req, res): Promise<void> => {
    const parsed = SaveReconciliationBody.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
    try {
      validateRows(parsed.data, confirm);
      const state = await db.transaction(async tx => {
        const id = idOf(req.params.id);
        const current = await fileContext(tx, id);
        if (parsed.data.version !== current.saved.version || parsed.data.contextFingerprint !== current.state.contextFingerprint) throw new EvidenceError("The calculation context or saved inputs changed. Reload and review before saving.");
        const inputs = { rows: parsed.data.rows, scopeExplanation: parsed.data.scopeExplanation };
        if (confirm && evidenceFingerprint(inputs) !== evidenceFingerprint({ rows: current.saved.rows, scopeExplanation: current.saved.scopeExplanation })) throw new EvidenceError("Save your input changes before confirming the reconciliation.");
        const saved: Saved = {
          ...inputs, version: current.saved.version + 1, confirmations: [...current.saved.confirmations],
        };
        if (confirm) saved.confirmations.push({
          ...inputs, version: saved.confirmations.length + 1, contextFingerprint: current.state.contextFingerprint,
          inputFingerprint: evidenceFingerprint(inputs), confirmedAt: new Date().toISOString(), confirmedBy: author(req),
          calculationContext: current.calculationContext,
        });
        await tx.update(filesTable).set({ reconciliation: saved as unknown as Record<string, unknown> }).where(eq(filesTable.id, id));
        return (await fileContext(tx, id)).state;
      });
      res.json(checkedState(state));
    } catch (e) { if (e instanceof EvidenceError) { res.status(e.status).json({ error: e.message }); return; } throw e; }
  });
}
router.get("/clients/:id/depreciation-policies", async (req, res): Promise<void> => {
  const [client] = await db.select().from(clientsTable).where(and(eq(clientsTable.id, idOf(req.params.id)), isNull(clientsTable.deletedAt)));
  if (!client) { res.status(404).json({ error: "Client not found" }); return; }
  res.json(client.depreciationPolicies ?? []);
});
router.post("/clients/:id/depreciation-policies", async (req, res): Promise<void> => {
  const parsed = AdoptClientDepreciationPolicyBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  const p = parsed.data;
  const issues = depreciationIssues(p.salvage, "2000-01-01", p);
  if (!nonblank(p.label, p.sourceReference) || issues.length) { res.status(400).json({ error: issues.join(" ") || "Enter the policy label and source." }); return; }
  try {
    const policies = await db.transaction(async tx => {
      const id = idOf(req.params.id);
      const [client] = await tx.select().from(clientsTable).where(and(eq(clientsTable.id, id), isNull(clientsTable.deletedAt))).for("update");
      if (!client) throw new EvidenceError("Client not found", 404);
      const history = (client.depreciationPolicies ?? []) as unknown as ClientDepreciationPolicy[];
      if (p.expectedVersion !== history.length) throw new EvidenceError("Client policies changed. Reload before adopting a new version.");
      const { expectedVersion: _, ...policy } = p;
      const next = [...history, { ...policy, version: history.length + 1, adoptedAt: new Date().toISOString(), adoptedBy: author(req) }];
      await tx.update(clientsTable).set({ depreciationPolicies: next as unknown as Record<string, unknown>[] }).where(eq(clientsTable.id, id));
      return next;
    });
    res.json(policies);
  } catch (e) { if (e instanceof EvidenceError) { res.status(e.status).json({ error: e.message }); return; } throw e; }
});
router.post("/loans/:id/asset-policy", async (req, res): Promise<void> => {
  const parsed = AdoptAssetPolicyBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  const p = parsed.data;
  if (!nonblank(p.assetKey, p.sourceReference, p.rationale)) { res.status(400).json({ error: "Record asset identity, source and adoption rationale." }); return; }
  try {
    const loan = await db.transaction(async tx => {
      const id = idOf(req.params.id);
      const [row] = await tx.select().from(loansTable).where(and(eq(loansTable.id, id), isNull(loansTable.deletedAt))).for("update");
      if (!row) throw new EvidenceError("Agreement not found", 404);
      const [file] = await tx.select().from(filesTable).where(and(eq(filesTable.id, row.fileId), isNull(filesTable.deletedAt)));
      if (!file) throw new EvidenceError("Year-End File not found", 404);
      if (!row.isCapitalLease && !row.collateralType) throw new EvidenceError("This agreement has no supported asset.", 400);
      const landOnly = !row.isCapitalLease && row.collateralType === "land";
      const issues = depreciationIssues(p.cost, p.inServiceDate, landOnly ? { ...p, usefulLifeYears: 1, method: "straight_line", salvage: 0 } : p);
      if (issues.length) throw new EvidenceError(issues.join(" "), 400);
      if (landOnly && (p.cost !== 0 || p.salvage !== 0)) throw new EvidenceError("Land is not depreciated: use zero depreciable cost/salvage and enter the land cost separately.", 400);
      const acquired = row.leaseChanges?.some(c => c.kind === "buyout" && c.ownership === "owned" && c.effectiveDate <= file.fiscalYearEnd);
      if (row.isCapitalLease && !row.transferOfOwnership && !row.bargainPurchaseOption && !acquired &&
        p.method === "straight_line" && p.usefulLifeYears !== (row.termMonths ?? Math.round(row.termYears * 12)) / 12) throw new EvidenceError("Without ownership transfer or a bargain purchase, ASPE 3065 requires the lease-term depreciation period, distinct from economic life.", 400);
      if (row.isCapitalLease && p.method === "declining_balance" && !row.transferOfOwnership && !row.bargainPurchaseOption && !acquired) throw new EvidenceError("A lease without ownership/BPO must depreciate over its lease term; use straight-line with the supported term.", 400);
      const history = (row.assetPolicyAdoptions ?? []) as unknown as AssetPolicyAdoption[];
      if (p.expectedVersion !== history.length) throw new EvidenceError("Asset policy changed. Reload before adopting.");
      const { expectedVersion: _, ...policy } = p;
      if (p.clientPolicyVersion != null) {
        const [client] = await tx.select().from(clientsTable).where(eq(clientsTable.id, file.clientId));
        if (!client?.depreciationPolicies?.some(v => v.version === p.clientPolicyVersion)) throw new EvidenceError("The selected client policy version is unavailable.", 400);
      }
      const next = [...history, { ...policy, expectedVersion: history.length, version: history.length + 1, effectiveYearEnd: file.fiscalYearEnd, adoptedAt: new Date().toISOString(), adoptedBy: author(req) }];
      if (row.isCapitalLease && row.leaseChanges?.length) {
        if (p.inServiceDate > row.leaseChanges[0].effectiveDate) throw new EvidenceError("The asset must be in service before its confirmed amendment/buyout.", 400);
        try {
          applyLeaseChanges({ ...row, assetPolicyAdoptions: next }, capitalLeaseBaseSchedule(row));
        } catch (e) { throw new EvidenceError(e instanceof Error ? e.message : "The adopted policy cannot support the confirmed lease changes.", 400); }
      }
      const [updated] = await tx.update(loansTable).set({ assetPolicyAdoptions: next }).where(eq(loansTable.id, id)).returning();
      return updated;
    });
    const events = await loadActiveEvents([loan]);
    res.json(cleanLoan(loan, events.get(loan.id)?.principal, events.get(loan.id)?.rates));
  } catch (e) { if (e instanceof EvidenceError) { res.status(e.status).json({ error: e.message }); return; } throw e; }
});
export default router;
