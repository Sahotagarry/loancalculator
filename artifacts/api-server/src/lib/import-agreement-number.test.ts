import { afterEach, expect, it, vi } from "vitest";
import { extractLoanOrLease } from "./azure-extract";
import type { AzureSettings } from "./azure-settings";

afterEach(() => vi.unstubAllGlobals());
const settings = { openaiEndpoint: "https://example.invalid", openaiDeployment: "test" } as AzureSettings;
it.each(["loan", "lease", "master_agreement"])("retains documented %s identifiers as strings", async classification => {
  const payload = { classification, confidence: 0.99, reasoning: "Synthetic terms.",
    loan: classification === "loan" ? { agreementNumber: " 001-Ab/29 " } : null,
    lease: classification === "lease" ? { agreementNumber: "001-Ab/29" } : null,
    facilities: classification === "master_agreement" ? [{ agreementNumber: "001-Ab/29" }] : null };
  const fetch = vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { content: JSON.stringify(payload) } }] }));
  vi.stubGlobal("fetch", fetch);
  const result = await extractLoanOrLease(settings, "Agreement No.: 001-Ab/29");
  const item = result.loan ?? result.lease ?? result.facilities?.[0];
  expect(item?.agreementNumber).toBe("001-Ab/29");
  const prompt = JSON.parse(fetch.mock.calls[0][1].body).messages[0].content;
  expect(prompt).toContain("Do not use a vehicle VIN");
  expect(prompt).toContain("Preserve leading zeros");
});
it.each([null, "Not in source", 12345])("does not invent or coerce an identifier from %j", async agreementNumber => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { content: JSON.stringify({
    classification: "loan", confidence: 0.9, reasoning: "Synthetic", loan: { agreementNumber },
  }) } }] })));
  const result = await extractLoanOrLease(settings, "Equipment financing. Invoice 12345.");
  expect(result.loan?.agreementNumber ?? null).toBeNull();
});
