import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FvDecisionPanel } from "../components/fv-decision-panel";

const props = {
  loan: {
    principal: 100000, interestRate: 1, amortizationYears: 5, termYears: 5,
    startDate: "2024-01-01", paymentFrequency: "monthly", fvRate: null,
  },
  isLowRate: true, isVeryLowRate: false, rate: 1,
  suggestedFvRate: 8, confirmFvDecision: { isPending: false },
  primeData: null,
};

describe("FV panel direct-load dependency ordering", () => {
  it("waits safely for Year-End File data when a low-rate loan arrives first", () => {
    expect(renderToString(createElement(FvDecisionPanel, { ...props, file: undefined }))).toBe("");
  });
  it("renders the preview once the reporting thresholds arrive", () => {
    const html = renderToString(createElement(FvDecisionPanel, {
      ...props, file: { trivialThreshold: 30000, materiality: 50000 },
    }));
    expect(html).toContain("Preview FV difference");
    expect(html).toContain("$30,000.00");
    expect(html).toContain("$50,000.00");
  });
});
