import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const fixtures = vi.hoisted(() => ({
  loan: {} as Record<string, unknown>,
  documentsAllowed: true,
  tables: { loans: { id: "loan-id", deletedAt: "loan-deleted" }, files: { id: "file-id", deletedAt: "file-deleted" },
    revisions: { loanId: "revision-loan", revisionNumber: "revision-number" }, events: { setId: "event-set" } },
}));
vi.mock("@workspace/db", () => {
  const query = () => {
    let table: unknown;
    const q = {
      from(t: unknown) { table = t; return q; }, where() { return q; }, limit() { return q; }, orderBy() { return q; },
      then(resolve: (value: unknown) => unknown) {
        return Promise.resolve(resolve(table === fixtures.tables.loans ? [fixtures.loan] : table === fixtures.tables.files
          ? [{ id: "file", clientId: "client", deletedAt: null }] : table === fixtures.tables.revisions ? [{ revisionNumber: 1 }] : []));
      },
    };
    return q;
  };
  const tx = {
    select: query, execute: async () => undefined,
    update: () => ({ set: (patch: Record<string, unknown>) => ({ where: () => ({
      returning: async () => { fixtures.loan = { ...fixtures.loan, ...patch }; return [fixtures.loan]; },
    }) }) }),
  };
  return { db: { ...tx, transaction: (fn: (t: typeof tx) => unknown) => fn(tx) },
    loansTable: fixtures.tables.loans, filesTable: fixtures.tables.files,
    loanContractRevisionsTable: fixtures.tables.revisions, loanEventsTable: fixtures.tables.events };
});
vi.mock("../lib/loan-contract-revisions", () => ({
  appendContractRevision: async (_tx: unknown, loan: Record<string, unknown>) => {
    fixtures.loan = { ...loan, currentRevisionId: "revision-2" }; return fixtures.loan;
  },
}));
vi.mock("../lib/document-store", () => ({
  documentBelongsTo: async () => fixtures.documentsAllowed,
  retrieveDocument: async () => Buffer.from("%PDF-test"),
  storeDocument: async () => "document:test",
}));
vi.mock("../lib/azure-settings", () => ({
  UserFacingError: class extends Error { constructor(message: string, public status = 400) { super(message); } },
  loadAzureSettings: async () => ({}), requireSettings: () => undefined,
}));
vi.mock("../lib/azure-doc-intel", () => ({ readPdfText: async () => "Executed settlement agreement" }));
vi.mock("../lib/lease-change-extract", () => ({ extractLeaseChange: vi.fn() }));
import router from "./lease-changes";
import { UserFacingError } from "../lib/azure-settings";
import { extractLeaseChange } from "../lib/lease-change-extract";
import { GetLeaseChangesResponse, PreviewLeaseChangeResponse } from "@workspace/api-zod";

const change = {
  kind: "buyout", effectiveDate: "2025-07-01", sameDayPayment: "replace", sourceReference: "Executed settlement statement",
  rationale: "Title transfers on final settlement.", cashFlows: [], settlementPrincipal: 5500, settlementInterest: 50,
  settlementInterestTreatment: "separate", fees: 25, feeTreatment: "expense", tax: 0, taxTreatment: "excluded",
  ownership: "owned", remainingAssetLifeMonths: 24, issues: [], resolvedIssues: [],
};
let server: Server, origin: string;
const request = (path = "", body?: unknown) => fetch(`${origin}/loans/lease/lease-changes${path}`, body === undefined ? undefined : {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const input = (extra = {}) => ({ expectedVersion: 0, expectedRevisionId: "revision-1", change, ...extra });
beforeAll(async () => {
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.auth = { objectId: "reviewer", tenantId: "tenant", firmId: "firm" } as Express.Request["auth"]; next(); });
  app.use(router);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err instanceof UserFacingError ? err.status : 500).json({ error: (err as Error).message });
  });
  await new Promise<void>(resolve => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));
beforeEach(() => {
  fixtures.documentsAllowed = true;
  fixtures.loan = { id: "lease", fileId: "file", isCapitalLease: true, principal: "12000", downPayment: "0",
    interestRate: "0", amortizationYears: 1, termYears: 1, startDate: "2025-01-01", paymentOverride: "1000",
    paymentFrequency: "monthly", assetCost: "12000", assetUsefulLife: 3, leaseChanges: null,
    leaseChangeDraft: null, leaseChangeVersion: 0, currentRevisionId: "revision-1" };
});
describe("capital lease change persistence boundary", () => {
  it("saves/reopens/cancels drafts without changing confirmed accounting", async () => {
    expect((await request("/draft", input())).status).toBe(200);
    const loaded = await (await request()).json();
    expect(loaded).toMatchObject({ version: 1, draft: { kind: "buyout", revisionId: "revision-1" }, confirmed: [] });
    expect(fixtures.loan.leaseChanges).toBeNull();
    expect((await request("/draft", input({ expectedVersion: 1, cancel: true }))).status).toBe(200);
    expect(GetLeaseChangesResponse.parse(await (await request()).json()).draft).toBeUndefined();
    expect(fixtures.loan.leaseChanges).toBeNull();
  });
  it("previews without writing and confirms exactly once with server-owned identity", async () => {
    const preview = PreviewLeaseChangeResponse.parse(await (await request("/preview", input())).json());
    expect(preview).toMatchObject({ liabilityBefore: 6000, liabilityAfter: 0, cash: 5575 });
    expect(fixtures.loan.leaseChanges).toBeNull();
    const confirmed = GetLeaseChangesResponse.parse(await (await request("/confirm", input({ previewHash: preview.previewHash }))).json());
    expect(confirmed.confirmed).toHaveLength(1);
    expect(confirmed.confirmed[0]).toMatchObject({ confirmedBy: "reviewer", revisionId: "revision-1" });
    expect(confirmed.revisionId).toBe("revision-2");
    expect((await request("/confirm", input({ previewHash: preview.previewHash }))).status).toBe(409);
    expect(GetLeaseChangesResponse.parse(await (await request()).json()).confirmed).toEqual(confirmed.confirmed);
  });
  it.each(["/draft", "/preview", "/confirm"])("rejects stale versions at %s", async path => {
    const r = await request(path, input({ expectedVersion: 9 }));
    expect(r.status).toBe(409);
    expect(fixtures.loan.leaseChanges).toBeNull();
  });
  it("rejects changed original revisions and tampered preview facts", async () => {
    expect((await request("/preview", input({ expectedRevisionId: "old-revision" }))).status).toBe(409);
    const preview = PreviewLeaseChangeResponse.parse(await (await request("/preview", input())).json());
    expect((await request("/confirm", input({ change: { ...change, settlementPrincipal: 5400 }, previewHash: preview.previewHash }))).status).toBe(409);
    expect(fixtures.loan.leaseChanges).toBeNull();
  });
  it("requires preview and resolved material evidence before confirmation", async () => {
    expect((await request("/confirm", input())).status).toBe(409);
    expect((await request("/preview", input({ change: { ...change, issues: ["Not executed"], resolvedIssues: [] } }))).status).toBe(400);
    expect(fixtures.loan.leaseChanges).toBeNull();
  });
  it("rejects documents owned by another Year-End File", async () => {
    fixtures.documentsAllowed = false;
    expect((await request("/draft", input({ change: { ...change, documentId: "document:other" } }))).status).toBe(400);
    expect(fixtures.loan.leaseChangeDraft).toBeNull();
  });
  it("preserves the previously saved draft after a failed confirmation", async () => {
    await request("/draft", input());
    const saved = structuredClone(fixtures.loan.leaseChangeDraft);
    expect((await request("/confirm", input({ expectedVersion: 1, previewHash: "bad" }))).status).toBe(409);
    expect(fixtures.loan.leaseChangeDraft).toEqual(saved);
  });
  it("rejects non-capital leases", async () => {
    fixtures.loan.isCapitalLease = false;
    expect((await request()).status).toBe(404);
  });
  it("uploads a contextual proposal but never changes accounting automatically", async () => {
    vi.mocked(extractLeaseChange).mockResolvedValue(change as never);
    const form = new FormData(); form.append("kind", "buyout"); form.append("file", new Blob(["%PDF-test"], { type: "application/pdf" }), "settlement.pdf");
    const r = await fetch(`${origin}/loans/lease/lease-changes/import`, { method: "POST", body: form });
    expect(r.status).toBe(200); expect(await r.json()).toMatchObject({ documentId: "document:test", kind: "buyout" });
    expect(extractLeaseChange).toHaveBeenCalledWith({}, "Executed settlement agreement", expect.objectContaining({ id: "lease" }), "buyout");
    expect(fixtures.loan.leaseChanges).toBeNull();
  });
  it("edits a confirmed buyout date via preview and confirm while preserving its id", async () => {
    const initialPreview = PreviewLeaseChangeResponse.parse(await (await request("/preview", input())).json());
    const initial = GetLeaseChangesResponse.parse(await (await request("/confirm", input({ previewHash: initialPreview.previewHash }))).json());
    const buyoutId = initial.confirmed[0].id!;

    const corrected = { ...change, effectiveDate: "2025-05-01" };
    const editInput = (extra = {}) => ({
      expectedVersion: initial.version,
      expectedRevisionId: initial.revisionId,
      replaceChangeId: buyoutId,
      change: corrected,
      ...extra,
    });

    const draftRes = await request("/draft", editInput());
    expect(draftRes.status).toBe(200);
    const drafted = GetLeaseChangesResponse.parse(await draftRes.json());
    expect(drafted.draft?.replaceChangeId).toBe(buyoutId);
    expect(drafted.draft?.effectiveDate).toBe("2025-05-01");
    expect(drafted.confirmed[0].effectiveDate).toBe("2025-07-01");

    const editPreviewRes = await request("/preview", editInput({ expectedVersion: drafted.version }));
    expect(editPreviewRes.status).toBe(200);
    const editPreview = PreviewLeaseChangeResponse.parse(await editPreviewRes.json());
    expect(editPreview.liabilityBefore).toBe(8000);
    expect(editPreview.afterMaturity).toBe("2025-05-01");

    const editConfirmRes = await request("/confirm", editInput({ expectedVersion: drafted.version, previewHash: editPreview.previewHash }));
    expect(editConfirmRes.status).toBe(200);
    const updated = GetLeaseChangesResponse.parse(await editConfirmRes.json());
    expect(updated.confirmed).toHaveLength(1);
    expect(updated.confirmed[0].id).toBe(buyoutId);
    expect(updated.confirmed[0].effectiveDate).toBe("2025-05-01");
    expect(updated.confirmed[0].replaceChangeId).toBeUndefined();
    expect(updated.draft).toBeUndefined();
  });
  it("rejects unknown replaceChangeId and cross-kind replacement", async () => {
    const initialPreview = PreviewLeaseChangeResponse.parse(await (await request("/preview", input())).json());
    const initial = GetLeaseChangesResponse.parse(await (await request("/confirm", input({ previewHash: initialPreview.previewHash }))).json());
    const buyoutId = initial.confirmed[0].id!;

    const missingRes = await request("/preview", {
      expectedVersion: initial.version,
      expectedRevisionId: initial.revisionId,
      replaceChangeId: "nonexistent-id",
      change,
    });
    expect(missingRes.status).toBe(404);

    const wrongKindRes = await request("/preview", {
      expectedVersion: initial.version,
      expectedRevisionId: initial.revisionId,
      replaceChangeId: buyoutId,
      change: {
        ...change,
        kind: "amendment",
        ownership: "unchanged",
        settlementPrincipal: 0,
        settlementInterest: 0,
        fees: 0,
        cashFlows: [{ date: "2025-08-01", amount: 1000, sourceReference: "Amendment" }],
      },
    });
    expect(wrongKindRes.status).toBe(400);
  });
  it("allows editing a confirmed change that retains an already-verified rolled-forward documentId", async () => {
    fixtures.loan.leaseChanges = [{ ...change, id: "rolled-buyout", documentId: "document:prior-file", confirmedAt: "2025-07-02T00:00:00Z", confirmedBy: "reviewer", revisionId: "revision-1" }];
    fixtures.documentsAllowed = false;
    const corrected = { ...change, effectiveDate: "2025-06-01", documentId: "document:prior-file" };
    const previewRes = await request("/preview", {
      expectedVersion: 0,
      expectedRevisionId: "revision-1",
      replaceChangeId: "rolled-buyout",
      change: corrected,
    });
    expect(previewRes.status).toBe(200);
    const previewData = PreviewLeaseChangeResponse.parse(await previewRes.json());
    const confirmRes = await request("/confirm", {
      expectedVersion: 0,
      expectedRevisionId: "revision-1",
      replaceChangeId: "rolled-buyout",
      change: corrected,
      previewHash: previewData.previewHash,
    });
    expect(confirmRes.status).toBe(200);
    const updated = GetLeaseChangesResponse.parse(await confirmRes.json());
    expect(updated.confirmed[0].effectiveDate).toBe("2025-06-01");
    expect(updated.confirmed[0].documentId).toBe("document:prior-file");
  });
});
