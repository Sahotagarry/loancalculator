import type { Loan } from "@workspace/api-client-react";

/** Explain evidence separately from the policy actually retained by the engine. */
export function leaseOwnershipExplanation(loan: Loan, yearEnd: string): string {
  const buyout = [...(loan.leaseChanges ?? [])]
    .filter(c => c.kind === "buyout" && c.ownership === "owned" && c.effectiveDate <= yearEnd)
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate))[0];
  if (buyout) return `Owned following the buyout on ${buyout.effectiveDate}. This later acquisition is not evidence of ownership transfer or a bargain purchase option at commencement. The buyout's supported remaining asset life applies prospectively; earlier depreciation is retained.`;
  if (loan.transferOfOwnership || loan.bargainPurchaseOption)
    return `${loan.transferOfOwnership ? "Transfer of ownership is recorded" : "A bargain purchase option is recorded"}: ASPE 3065.17 uses the asset's economic life.`;
  const legacy = loan.leaseEndingTerms?.assetAmortizationPolicy !== "aspe_3065";
  return `No ownership transfer or bargain purchase option is recorded. ASPE 3065.17 uses the lease term rather than economic life in that case.${legacy ? " This legacy lease retains its existing saved depreciation basis; it has not been automatically reassessed. Adopting a policy below is a deliberate reassessment, not confirmation that ownership exists." : ""}`;
}
