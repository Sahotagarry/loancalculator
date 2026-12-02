import { afterEach, describe, expect, it } from "vitest";
import { queryClient } from "./queryClient";
import { QueryObserver } from "@tanstack/react-query";
import { getGetReconciliationQueryKey } from "@workspace/api-client-react";

afterEach(() => queryClient.clear());
describe("reconciliation invalidation after writes", () => {
  const key = getGetReconciliationQueryKey("year-end");
  it.each(["updateLoan", "confirmLeaseChange", "adoptAssetPolicy", "updateFile", "deleteLoan", "updateMasterAgreement"])(
    "marks cached reconciliation stale after %s without discarding its saved inputs", async operation => {
      const data = { rows: [{ key: "loans|Lender|current", amount: -123 }], contextFingerprint: "before" };
      queryClient.setQueryData(key, data);
      await queryClient.getMutationCache().build(queryClient, {
        mutationKey: [operation], mutationFn: async () => ({ ok: true }),
      }).execute(undefined);
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryData(key)).toEqual(data);
    },
  );
  it.each(["saveReconciliation", "confirmReconciliation", "previewLeaseChange"])(
    "does not invalidate the authoritative response during %s", async operation => {
      queryClient.setQueryData(key, { version: 2 });
      await queryClient.getMutationCache().build(queryClient, {
        mutationKey: [operation], mutationFn: async () => ({}),
      }).execute(undefined);
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
    },
  );
  it("refetches mounted calculations after an edit instead of requiring a full reload", async () => {
    let liability = 1000;
    queryClient.setQueryData(key, { liability });
    const observer = new QueryObserver(queryClient, {
      queryKey: key, queryFn: async () => ({ liability }), staleTime: Infinity,
    });
    const stop = observer.subscribe(() => {});
    try {
      liability = 0;
      const refreshed = new Promise<void>(resolve => {
        const unsubscribe = observer.subscribe(result => {
          if (result.data?.liability === 0 && !result.isFetching) { unsubscribe(); resolve(); }
        });
      });
      await queryClient.getMutationCache().build(queryClient, {
        mutationKey: ["confirmLeaseChange"], mutationFn: async () => ({}),
      }).execute(undefined);
      await refreshed;
      expect(queryClient.getQueryData(key)).toEqual({ liability: 0 });
    } finally { stop(); }
  });
});
