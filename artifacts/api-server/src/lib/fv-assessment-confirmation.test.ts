import { describe, expect, it, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  results: [] as unknown[][],
  inserted: null as any,
  projected: null as any,
}));
vi.mock("@workspace/db", async importOriginal => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    db: {
      transaction: async (fn: any) => {
        const tx = {
          execute: vi.fn().mockResolvedValue(undefined),
          select: () => {
            const rows = state.results.shift() ?? [];
            const query: any = {
              from: () => query, where: () => query, orderBy: () => query, limit: () => query,
              then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject),
            };
            return query;
          },
          insert: () => ({ values: (values: any) => {
            state.inserted = values;
            return { returning: async () => [{ ...values, id: "new-confirmation", confirmedAt: new Date() }] };
          } }),
          update: () => ({ set: (values: any) => {
            state.projected = values;
            return { where: async () => undefined };
          } }),
        };
        return fn(tx);
      },
    },
  };
});
import { confirmFvDecision } from "./fv-decisions";

const loan = {
  id: "loan", fileId: "file", principal: "100000", downPayment: "0",
  interestRate: "1", amortizationYears: 5, termYears: 5, startDate: "2024-01-01",
  paymentFrequency: "monthly", rateType: "fixed", paymentTiming: "end",
  currentRevisionId: "revision", currentRevisionHash: "contract", calculationVersion: "1",
  activeEventSetId: null, activeEventSetVersion: 0, activeEventSetHash: null,
};
beforeEach(() => {
  state.results = [[loan], [{ id: "file", fiscalYearEnd: "2026-12-31", trivialThreshold: "10000", materiality: "20000" }], []];
  state.inserted = null;
  state.projected = null;
});

describe("confirmation persists the actual assessed measurement", () => {
  it.each(["trivial", "immaterial", "use_fv"] as const)("preserves the rate and difference for %s without adopting FV for other treatments", async treatment => {
    const result = await confirmFvDecision("loan", {
      expectedVersion: 0, treatment, marketEffectiveRate: 8,
      rationaleNote: treatment === "use_fv" ? null : "Reviewed difference",
      confirmedBy: "AB",
    });
    expect(result.marketEffectiveRate).toBe("8");
    expect(result.evidence.assessment).toMatchObject({ marketRate: 8, financedAmount: 100000 });
    expect(result.evidence.assessment!.absoluteDifference).toBeGreaterThan(0);
    expect(result.evidence.reportingContext.trivialThreshold).toBe("10000");
    expect(state.projected.fvRate).toBe(treatment === "use_fv" ? "8" : null);
    expect(state.projected.fvDecision).toBe(treatment);
  });
  it("does not overwrite the historical confirmation on reconfirmation", async () => {
    const previous = { version: 1, treatment: "trivial", marketEffectiveRate: "6.45", evidence: { assessment: { difference: 100 } } };
    const frozen = JSON.stringify(previous);
    state.results[2] = [previous];
    await confirmFvDecision("loan", {
      expectedVersion: 1, treatment: "trivial", marketEffectiveRate: 8,
      rationaleNote: "New reviewed difference", confirmedBy: "AB",
    });
    expect(state.inserted.version).toBe(2);
    expect(JSON.stringify(previous)).toBe(frozen);
  });
});
