import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./azure-extract", () => ({ callChatCompletions: vi.fn() }));
vi.mock("./azure-settings", () => ({ UserFacingError: class extends Error { constructor(message: string, public status = 400) { super(message); } } }));
import { callChatCompletions } from "./azure-extract";
import { extractLeaseChange } from "./lease-change-extract";
import type { AzureSettings } from "./azure-settings";
const selected = { principal: 12000, interestRate: 0, termYears: 1, amortizationYears: 1, startDate: "2025-01-01" };
const proposal = { kind: "buyout", effectiveDate: "2025-07-01", sameDayPayment: "replace",
  sourceReference: 'Page 1: "Settlement principal $5,500"', rationale: "Actual title transfer at settlement",
  cashFlows: [], settlementPrincipal: 5500, settlementInterest: 0, settlementInterestTreatment: "separate",
  fees: 0, feeTreatment: "expense", tax: 0, taxTreatment: "excluded", ownership: "owned",
  remainingAssetLifeMonths: 24, issues: [], resolvedIssues: [] };
const response = (value: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }));
beforeEach(() => vi.mocked(callChatCompletions).mockResolvedValue(response(proposal)));
describe("contextual lease change document evidence", () => {
  it("includes the selected lease context and requests sources without assuming replacement", async () => {
    const result = await extractLeaseChange({} as AzureSettings, "Settlement principal $5,500", selected, "buyout");
    expect(result.issues).toEqual([]);
    const messages = vi.mocked(callChatCompletions).mock.calls.at(-1)![1];
    expect(messages[0].content).toContain("NEVER invent facts or assume termination/replacement");
    expect(JSON.parse(messages[1].content)).toMatchObject({ selectedLease: selected, documentText: "Settlement principal $5,500" });
    expect(result.confirmedAt).toBeUndefined();
  });
  it("flags unsupported proposed amounts instead of treating them as confirmed", async () => {
    const result = await extractLeaseChange({} as AzureSettings, "Settlement principal $4,800", selected, "buyout");
    expect(result.issues.some(i => i.includes("5500"))).toBe(true);
    expect(result.resolvedIssues).toEqual([]);
  });
  it("preserves material conflicts but removes model-authored confirmation identity", async () => {
    vi.mocked(callChatCompletions).mockResolvedValue(response({ ...proposal, issues: ["Quote only; execution unproven"],
      resolvedIssues: ["Quote only; execution unproven"], id: "fake", confirmedBy: "model", confirmedAt: "yesterday" }));
    const result = await extractLeaseChange({} as AzureSettings, "Principal $5,500", selected, "buyout");
    expect(result.issues).toContain("Quote only; execution unproven");
    expect(result.resolvedIssues).toEqual([]);
    expect(result.id).toBeUndefined(); expect(result.confirmedBy).toBeUndefined();
  });
  it("fails explicitly for unreadable or truncated analysis without substituting invented terms", async () => {
    vi.mocked(callChatCompletions).mockResolvedValue(new Response('{"choices":[]}'));
    await expect(extractLeaseChange({} as AzureSettings, "document", selected, "buyout")).rejects.toThrow("unreadable");
    await expect(extractLeaseChange({} as AzureSettings, "x".repeat(240001), selected, "buyout")).rejects.toThrow("too long");
  });
});
