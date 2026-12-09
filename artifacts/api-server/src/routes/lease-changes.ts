import { Router, type IRouter } from "express";
import multer from "multer";
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db, filesTable, loansTable, loanContractRevisionsTable, loanEventsTable, type Loan } from "@workspace/db";
import { GetLeaseChangesParams, SaveLeaseChangeDraftBody, PreviewLeaseChangeBody, ConfirmLeaseChangeBody, ImportLeaseChangeResponse } from "@workspace/api-zod";
import { applyLeaseChanges, capitalLeaseBaseSchedule, type LeaseChange, type AmortizationResult } from "@workspace/amortization";
import { appendContractRevision } from "../lib/loan-contract-revisions";
import { documentBelongsTo, retrieveDocument, storeDocument } from "../lib/document-store";
import { loadAzureSettings, requireSettings, UserFacingError } from "../lib/azure-settings";
import { readPdfText } from "../lib/azure-doc-intel";
import { extractLeaseChange } from "../lib/lease-change-extract";

const router: IRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
const history = (loan: Loan) => ({
  version: loan.leaseChangeVersion, revisionId: loan.currentRevisionId!,
  draft: loan.leaseChangeDraft ?? undefined, confirmed: loan.leaseChanges ?? [],
});
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function selected(tx: Tx, id: string): Promise<Loan> {
  const [loan] = await tx.select().from(loansTable).where(and(eq(loansTable.id, id), isNull(loansTable.deletedAt)));
  if (!loan?.isCapitalLease) throw new UserFacingError("Capital lease not found.", 404);
  if (!loan.currentRevisionId) return appendContractRevision(tx, loan, 1, "Original capital lease baseline");
  return loan;
}
function fresh(loan: Loan, data: { expectedVersion: number; expectedRevisionId: string }) {
  if (loan.leaseChangeVersion !== data.expectedVersion || loan.currentRevisionId !== data.expectedRevisionId) {
    throw new UserFacingError("The lease or draft changed elsewhere. Your inputs are preserved. Reload the latest evidence and review a new preview before confirming.", 409);
  }
}
async function baseSchedule(tx: Tx, loan: Loan, visited = new Set<string>()): Promise<AmortizationResult> {
  if (visited.has(loan.id)) throw new UserFacingError("Lease predecessor evidence contains a cycle.", 409);
  visited.add(loan.id);
  const events = loan.activeEventSetId ? await tx.select().from(loanEventsTable).where(eq(loanEventsTable.setId, loan.activeEventSetId)) : [];
  // The legacy engine has different principal-event conventions; never silently discard that evidence.
  if (loan.rateType === "prime_linked") throw new UserFacingError("This lease has unresolved variable-rate evidence. Confirm a supported fixed-rate capital lease basis before processing a change.", 409);
  let baseline = capitalLeaseBaseSchedule({ ...loan, activeEvents: events.filter(e => e.kind === "principal_prepayment").map(e => ({
    ...e, ordering: e.ordering as "before_scheduled_payment" | "after_scheduled_payment", treatment: e.treatment as "keep_payment" | "keep_maturity",
  })) });
  if (loan.predecessorAgreementId && loan.modificationAssessment?.status === "confirmed") {
    const predecessor = await selected(tx, loan.predecessorAgreementId);
    if (loan.modificationAssessment.conclusion.accountingTreatment !== "new_lease" || !loan.modificationEffectiveDate) throw new UserFacingError("Resolve the predecessor lease transition before processing changes.", 409);
    const prior = applyLeaseChanges(predecessor, await baseSchedule(tx, predecessor, visited));
    const effective = new Date(`${loan.modificationEffectiveDate}T00:00:00`);
    const schedule = [...prior.schedule.filter(r => r.date <= effective), ...baseline.schedule.filter(r => r.date > effective)];
    baseline = { ...baseline, schedule, totalInterest: schedule.reduce((s, r) => s + r.interest, 0), totalPayment: schedule.reduce((s, r) => s + r.payment, 0) };
  }
  return baseline;
}
function resolveTarget(loan: Loan, replaceChangeId?: string): { targetIndex: number; target?: LeaseChange } {
  if (!replaceChangeId) return { targetIndex: -1 };
  const existing = loan.leaseChanges ?? [];
  const targetIndex = existing.findIndex(c => c.id === replaceChangeId);
  if (targetIndex < 0) throw new UserFacingError("Confirmed lease change not found.", 404);
  return { targetIndex, target: existing[targetIndex] };
}
async function preview(tx: Tx, loan: Loan, change: LeaseChange, replaceChangeId?: string) {
  const { targetIndex, target } = resolveTarget(loan, replaceChangeId);
  if (target && change.kind !== target.kind) {
    throw new UserFacingError(`Cannot replace a confirmed ${target.kind} with a ${change.kind}.`, 400);
  }
  const baseline = await baseSchedule(tx, loan);
  const existing = loan.leaseChanges ?? [];
  const before = applyLeaseChanges(loan, baseline, target ? existing.slice(0, targetIndex) : existing);
  const nextChanges = target
    ? existing.map((c, i) => (i === targetIndex ? { ...change, id: target.id } : c))
    : [...existing, change];
  const after = applyLeaseChanges(loan, baseline, nextChanges);
  const impact = after.leaseChangeImpacts[target ? targetIndex : after.leaseChangeImpacts.length - 1]!;
  const result = { ...impact, assetBefore: impact.assetBefore ?? 0, assetAfter: impact.assetAfter ?? 0,
    beforeMaturity: before.schedule.at(-1)?.date.toISOString().slice(0, 10) ?? loan.startDate,
    afterMaturity: after.schedule.at(-1)?.date.toISOString().slice(0, 10) ?? change.effectiveDate };
  const previewHash = createHash("sha256").update(JSON.stringify({
    revision: loan.currentRevisionId, version: loan.leaseChangeVersion, events: loan.activeEventSetHash,
    replaceChangeId: replaceChangeId ?? null, result,
  })).digest("hex");
  return { ...result, previewHash };
}
function editable(change: LeaseChange): LeaseChange {
  // All confirmation identity, timestamps and revision bindings are server-owned.
  const { id: _id, confirmedAt: _at, confirmedBy: _by, revisionId: _revision, replaceChangeId: _replace, ...input } = change;
  return input;
}
async function validateDocument(req: Express.Request, loan: Loan, change: LeaseChange, existingDocumentId?: string) {
  if (!change.documentId) return;
  if (existingDocumentId && change.documentId === existingDocumentId) return;
  const [file] = await db.select().from(filesTable).where(and(eq(filesTable.id, loan.fileId), isNull(filesTable.deletedAt)));
  if (!file || !await documentBelongsTo(change.documentId, { ...req.auth!, clientId: file.clientId, fileId: file.id })) {
    throw new UserFacingError("The supporting document does not belong to this Year-End File.", 400);
  }
}
router.get("/loans/:id/lease-changes", async (req, res): Promise<void> => {
  const { id } = GetLeaseChangesParams.parse(req.params);
  const loan = await db.transaction(tx => selected(tx, id));
  res.json(history(loan));
});
for (const action of ["draft", "preview", "confirm"] as const) {
  router.post(`/loans/:id/lease-changes/${action}`, async (req, res): Promise<void> => {
    const { id } = GetLeaseChangesParams.parse(req.params);
    const schema = action === "draft" ? SaveLeaseChangeDraftBody : action === "preview" ? PreviewLeaseChangeBody : ConfirmLeaseChangeBody;
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
    const data = parsed.data;
    try {
      const result = await db.transaction(async tx => {
        await tx.execute(sql`select id from loans where id = ${id} for update`);
        const loan = await selected(tx, id);
        fresh(loan, data);
        if (action === "draft") {
          if (!data.cancel && !data.change) throw new UserFacingError("A draft or explicit cancellation is required.", 400);
          const { target } = data.cancel ? { target: undefined } : resolveTarget(loan, data.replaceChangeId);
          if (target && data.change && data.change.kind !== target.kind) {
            throw new UserFacingError(`Cannot replace a confirmed ${target.kind} with a ${data.change.kind}.`, 400);
          }
          if (data.change) await validateDocument(req, loan, data.change, target?.documentId);
          const [saved] = await tx.update(loansTable).set({
            leaseChangeDraft: data.cancel ? null : {
              ...editable(data.change!),
              revisionId: loan.currentRevisionId!,
              ...(data.replaceChangeId ? { replaceChangeId: data.replaceChangeId } : {}),
            } as unknown as Record<string, unknown>,
            leaseChangeVersion: loan.leaseChangeVersion + 1,
          }).where(eq(loansTable.id, id)).returning();
          return history(saved);
        }
        if (!data.change) throw new UserFacingError("Lease change terms are required.", 400);
        const { targetIndex, target } = resolveTarget(loan, data.replaceChangeId);
        const change = editable(data.change);
        await validateDocument(req, loan, change, target?.documentId);
        const impact = await preview(tx, loan, change, data.replaceChangeId);
        if (action === "preview") return impact;
        if (!data.previewHash || data.previewHash !== impact.previewHash) throw new UserFacingError("The financial preview is stale. Review a new preview before confirming.", 409);
        const confirmed: LeaseChange = { ...change, id: target?.id ?? randomUUID(), confirmedAt: new Date().toISOString(),
          confirmedBy: req.auth!.objectId, revisionId: loan.currentRevisionId! };
        const existing = loan.leaseChanges ?? [];
        const nextChanges = target ? existing.map((c, i) => (i === targetIndex ? confirmed : c)) : [...existing, confirmed];
        const [saved] = await tx.update(loansTable).set({ leaseChanges: nextChanges,
          leaseChangeDraft: null, leaseChangeVersion: loan.leaseChangeVersion + 1,
        }).where(eq(loansTable.id, id)).returning();
        const [latest] = await tx.select().from(loanContractRevisionsTable).where(eq(loanContractRevisionsTable.loanId, id)).orderBy(desc(loanContractRevisionsTable.revisionNumber)).limit(1);
        const reason = target
          ? `Updated capital lease ${change.kind} effective ${change.effectiveDate}${target.effectiveDate !== change.effectiveDate ? ` (was ${target.effectiveDate})` : ""}`
          : `Confirmed capital lease ${change.kind} effective ${change.effectiveDate}`;
        return history(await appendContractRevision(tx, saved, (latest?.revisionNumber ?? 0) + 1, reason));
      });
      res.json(result);
    } catch (error) {
      if (error instanceof UserFacingError) throw error;
      if (error instanceof Error && !("code" in error) && !("cause" in error)) { res.status(400).json({ error: error.message }); return; }
      throw error;
    }
  });
}
router.post("/loans/:id/lease-changes/import", (req, res, next) => {
  upload.single("file")(req, res, error => {
    if (error) { res.status(400).json({ error: "Upload a PDF no larger than 20 MB." }); return; }
    next();
  });
}, async (req, res): Promise<void> => {
  const { id } = GetLeaseChangesParams.parse(req.params);
  const loan = await db.transaction(tx => selected(tx, id));
  const kind = req.body.kind;
  if (kind !== "amendment" && kind !== "buyout") { res.status(400).json({ error: "Choose amendment or buyout." }); return; }
  if (!req.file || !req.file.buffer.subarray(0, 5).toString("latin1").startsWith("%PDF-")) { res.status(400).json({ error: "Upload a valid PDF." }); return; }
  const settings = await loadAzureSettings();
  requireSettings(settings, ["docIntelEndpoint", "docIntelKey", "openaiEndpoint", "openaiKey", "openaiDeployment"], "Lease document analysis");
  const text = await readPdfText(settings, req.file.buffer);
  const [file] = await db.select().from(filesTable).where(and(eq(filesTable.id, loan.fileId), isNull(filesTable.deletedAt)));
  if (!file) throw new UserFacingError("Year-End File not found.", 404);
  const change = await extractLeaseChange(settings, text, loan, kind);
  change.documentId = await storeDocument(settings, req.file.buffer, req.file.originalname, {
    ...req.auth!, clientId: file.clientId, fileId: file.id, uploaderObjectId: req.auth!.objectId,
  });
  res.json(ImportLeaseChangeResponse.parse(change));
});
router.get("/loans/:id/lease-changes/:changeId/document", async (req, res): Promise<void> => {
  const { id } = GetLeaseChangesParams.parse(req.params);
  const loan = await db.transaction(tx => selected(tx, id));
  const change = loan.leaseChanges?.find(c => c.id === req.params.changeId);
  if (!change?.documentId) throw new UserFacingError("Supporting document not found.", 404);
  // Rolled-forward evidence keeps its original ownership. Verify same-client source lineage.
  let source = loan;
  const seen = new Set<string>();
  while (!seen.has(source.id)) {
    seen.add(source.id);
    const [ownedFile] = await db.select().from(filesTable).where(and(eq(filesTable.id, source.fileId), isNull(filesTable.deletedAt)));
    if (ownedFile && await documentBelongsTo(change.documentId, { ...req.auth!, clientId: ownedFile.clientId, fileId: ownedFile.id })) break;
    if (!source.rolledFromId) throw new UserFacingError("Supporting document not found in the verified lease lineage.", 404);
    const original = await db.transaction(tx => selected(tx, source.rolledFromId!));
    const files = await db.select().from(filesTable).where(sql`${filesTable.id} in (${source.fileId}, ${original.fileId})`);
    if (files.length !== 2 || files[0].clientId !== files[1].clientId || files.some(f => f.deletedAt)) break;
    source = original;
  }
  await validateDocument(req, source, change);
  const [file] = await db.select().from(filesTable).where(eq(filesTable.id, source.fileId));
  const bytes = await retrieveDocument(await loadAzureSettings(), change.documentId, { ...req.auth!, clientId: file.clientId, fileId: file.id });
  if (!bytes) throw new UserFacingError("Supporting document not found.", 404);
  res.type("pdf").send(bytes);
});
export default router;
