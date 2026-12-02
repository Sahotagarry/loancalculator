import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const store = vi.hoisted(() => ({
  file: {} as Record<string, any>, client: {} as Record<string, any>,
  loans: [] as Record<string, any>[],
  fileReads: 0,
  tables: { files: { id: "file-id", clientId: "file-client", deletedAt: "file-deleted" }, clients: { id: "client-id", deletedAt: "client-deleted" }, loans: { id: "loan-id", fileId: "loan-file", deletedAt: "loan-deleted" } },
}));
vi.mock("@workspace/db", () => {
  const query = () => {
    let table: unknown;
    const q = { from(t: unknown) { table = t; return q; }, where() { return q; }, orderBy() { return q; }, innerJoin() { return q; }, for() { return q; },
      then(resolve: (value: any) => unknown) {
        const files = table === store.tables.files ? (store.fileReads++ > 0 && store.file.rolledFromId === "missing" ? [] : [store.file]) : [];
        return Promise.resolve(resolve(structuredClone(table === store.tables.files ? files : table === store.tables.clients ? [store.client] : store.loans)));
      } };
    return q;
  };
  const tx = { select: query, execute: async () => undefined,
    update: (t: unknown) => ({ set: (data: Record<string, any>) => ({ where: async () => {
      Object.assign(t === store.tables.files ? store.file : store.client, structuredClone(data));
    } }) }) };
  return { db: { ...tx, transaction: (fn: (t: typeof tx) => unknown) => fn(tx) },
    filesTable: store.tables.files, clientsTable: store.tables.clients, loansTable: store.tables.loans };
});
vi.mock("./loans", () => ({ cleanLoan: (row: unknown) => row, loadActiveEvents: async () => new Map() }));
import router from "./reconciliation";
let server: Server, base: string;
beforeAll(async () => {
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { store.fileReads = 0; req.auth = { displayName: "Synthetic reviewer", objectId: "synthetic-reviewer" } as any; next(); });
  app.use(router);
  app.use((error: any, _req: any, res: any, _next: any) => res.status(500).json({ error: error.message }));
  server = app.listen(0); await new Promise<void>(resolve => server.on("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())));
beforeEach(() => {
  store.file = { id: "file", clientId: "client", fiscalYearEnd: "2025-09-30", reconciliation: null, rolledFromId: null };
  store.client = { id: "client", name: "Synthetic client", depreciationPolicies: null };
  store.loans = [];
});
async function request(path = "/files/file/reconciliation", method = "GET", data?: unknown): Promise<{ status: number; data: any }> {
  const response = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, ...(data ? { body: JSON.stringify(data) } : {}) });
  return { status: response.status, data: await response.json() };
}
describe("saved Year-End File reconciliation evidence", () => {
  it("validates responses without changing date-only loan fields into timezone-sensitive timestamps", async () => {
    store.loans = [{
      id: "loan", fileId: "file", name: "Synthetic loan", isCapitalLease: false,
      principal: "12000", downPayment: "0", interestRate: "5", amortizationYears: 3, termYears: 3,
      startDate: "2024-07-01", fiscalYearEnd: "2025-09-30", collateralInServiceDate: "2024-07-01",
      paymentFrequency: "monthly", paymentTiming: "end", graceTermMode: "included", ioMonths: 0,
      specificIoMonths: "", balloonPayment: "0", transferOfOwnership: false, bargainPurchaseOption: false,
      leaseTermPct: "0", pvPctFairValue: "0", specializedAsset: false, isOfficeProperty: false,
      freeRentMonths: 0, rentEscalationRate: "0", tenantImprovementAllowance: "0", otherInducements: "0",
      inducementReceivedInCash: false, covenantViolation: false, activeEventSetVersion: 0, activeEvents: [],
      createdAt: "2025-10-01T00:00:00Z", updatedAt: "2025-10-01T00:00:00Z",
    }];
    const response = await request();
    expect(response.status, JSON.stringify(response.data)).toBe(200);
    expect(response.data.loans[0]).toMatchObject({ startDate: "2024-07-01", fiscalYearEnd: "2025-09-30", collateralInServiceDate: "2024-07-01" });
  });
  it("reloads blanks, genuine zeros, account mappings and sources, and retains immutable confirmation history", async () => {
    const first = (await request()).data;
    const rows = [
      { key: "loans|lender|current", amount: 0, accountNumber: "2000", accountName: "Loan current", sourceReference: "L-1", explanation: "Confirmed nil balance", treatment: "already_recorded" },
      { key: "loans|lender|long_term", amount: null, accountNumber: "", accountName: "Loan long term", sourceReference: "", explanation: "", treatment: "unresolved" },
    ];
    const saved = await request(undefined, "PUT", { version: first.version, contextFingerprint: first.contextFingerprint, rows, scopeExplanation: "Application population only" });
    expect(saved.status).toBe(200);
    expect((await request()).data.rows).toEqual(rows);
    const confirmed = await request("/files/file/reconciliation/confirm", "POST", saved.data);
    expect(confirmed.status).toBe(200);
    expect(confirmed.data.reviewStatus).toBe("current");
    const snapshot = structuredClone(store.file.reconciliation.confirmations[0]);
    expect(snapshot.calculationContext).toMatchObject({ fiscalYearEnd: "2025-09-30", fileId: "file" });
    expect(confirmed.data.confirmations[0]).not.toHaveProperty("calculationContext");
    const edited = await request(undefined, "PUT", { ...confirmed.data, rows: [{ ...rows[0], amount: -1 }, rows[1]] });
    expect(edited.data.reviewStatus).toBe("stale");
    expect(store.file.reconciliation.confirmations[0]).toEqual(snapshot);
  });
  it("rejects stale version/context, unsaved reviews, duplicate rows and missing review evidence", async () => {
    const first = (await request()).data;
    const body = { ...first, rows: [{ key: "x", amount: 0, accountNumber: "", accountName: "", sourceReference: "", explanation: "", treatment: "unresolved" }] };
    expect((await request(undefined, "PUT", { ...body, version: 2 })).status).toBe(409);
    expect((await request(undefined, "PUT", { ...body, contextFingerprint: "old" })).status).toBe(409);
    expect((await request("/files/file/reconciliation/confirm", "POST", { ...body, rows: [{ ...body.rows[0], accountNumber: "2000", accountName: "Loan", sourceReference: "L-1", explanation: "Reviewed" }] })).status).toBe(409);
    expect((await request(undefined, "PUT", { ...body, rows: [...body.rows, ...body.rows] })).status).toBe(400);
    const saved = (await request(undefined, "PUT", body)).data;
    expect((await request("/files/file/reconciliation/confirm", "POST", saved)).status).toBe(400);
    store.file.fiscalYearEnd = "2026-09-30";
    expect((await request(undefined, "PUT", saved)).status).toBe(409);
  });
  it("keeps rolled-forward engagement balances/reviews blank and fails closed on broken comparative lineage", async () => {
    expect((await request()).data).toMatchObject({ version: 0, rows: [], confirmations: [], reviewStatus: "unreviewed" });
    store.file.rolledFromId = "missing";
    expect((await request()).status).toBe(409);
  });
});
