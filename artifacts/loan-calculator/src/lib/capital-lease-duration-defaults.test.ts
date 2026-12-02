import { Children, createElement, isValidElement, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LoanFormFields, type LoanFormMode, type LoanFormState } from "../components/loan-form-fields";
import { importedLoanDurations } from "./import-durations";
import { HELP_TOPICS } from "./help-content";

// Capture the actual form handlers without a browser or changes to production controls.
const { inputs, selectors } = vi.hoisted(() => ({
  inputs: new Map<string, ComponentProps<"input">>(),
  selectors: [] as Array<{ value: string; onValueChange: (value: string) => void; children: React.ReactNode }>,
}));
vi.mock("../components/ui/input", async importOriginal => {
  const original = await importOriginal<typeof import("../components/ui/input")>();
  return { ...original, Input: (props: ComponentProps<"input">) => {
    if (props.id) inputs.set(props.id, props);
    return createElement(original.Input, props);
  } };
});
vi.mock("../components/ui/select", async importOriginal => {
  const original = await importOriginal<typeof import("../components/ui/select")>();
  return { ...original, Select: (props: ComponentProps<typeof original.Select>) => {
    if (props.value && props.onValueChange) selectors.push(props as typeof selectors[number]);
    return createElement(original.Select, props);
  } };
});

function fixture(patch: Partial<LoanFormState> = {}): LoanFormState {
  return {
    name: "Synthetic lease", description: "", counterparty: null, isCapitalLease: true,
    principal: 100000, downPayment: 0, interestRate: 6, rateType: "fixed",
    amortizationYears: 5, termYears: 5, startDate: "2026-01-01",
    paymentFrequency: "monthly", paymentTiming: "end", graceTermMode: "included",
    firstPaymentDate: "", firstPaymentDateDerived: false, graceMonths: 0, ioMonths: 0,
    securityClauses: [], collateralType: "", assetUsefulLife: 10,
    ...patch,
  } as LoanFormState;
}

function renderForm(initial: LoanFormState, mode: LoanFormMode = "capital_lease", assessed = false) {
  let saved = initial;
  const setForm = vi.fn(action => { saved = typeof action === "function" ? action(saved) : action; });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, {
    client: new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } }),
    children: createElement(LoanFormFields, {
      form: initial, setForm, mode, ...(assessed ? { onReviewAssessment: () => {} } : {}),
    }),
  }));
  return { html, setForm, saved: () => saved };
}

function optionValues(children: ReactNode): string[] {
  return Children.toArray(children).flatMap(child => {
    if (!isValidElement<{ value?: string; children?: ReactNode }>(child)) return [];
    return [...(child.props.value ? [child.props.value] : []), ...optionValues(child.props.children)];
  });
}

beforeEach(() => { inputs.clear(); selectors.length = 0; });

describe("capital lease duration input defaults", () => {
  it.each([
    [5, 60], [4.5, 54], [49 / 12, 49], [0, ""],
  ])("opens stored %s years as %s months without writing back", (years, months) => {
    const form = fixture({ termYears: years as number, amortizationYears: years as number });
    const before = JSON.stringify(form);
    const view = renderForm(form);
    expect(inputs.get("term")?.value).toBe(months);
    expect(inputs.get("amort")?.value).toBe(months);
    expect(selectors.filter(s => s.value === "months")).toHaveLength(2);
    expect(view.setForm).not.toHaveBeenCalled();
    expect(JSON.stringify(form)).toBe(before);
    expect(inputs.get("assetLife")?.value).toBe(10);
    expect(view.html).toContain("Asset economic life (years)");
  });

  it("uses months even when a capital lease is passed through the default form mode", () => {
    renderForm(fixture(), "loan");
    expect(inputs.get("term")?.value).toBe(60);
    expect(inputs.get("amort")?.value).toBe(60);
  });

  it("retains imported month durations and separately entered amortization", () => {
    renderForm(fixture({
      ...importedLoanDurations({ termMonths: 54, amortizationMonths: 84 }),
      termMonths: 54,
    }));
    expect(inputs.get("term")?.value).toBe(54);
    expect(inputs.get("amort")?.value).toBe(84);
  });

  it.each(["term", "amort"])("converts manual %s months to stored years and reopens correctly", field => {
    const view = renderForm(fixture());
    inputs.get(field)?.onChange?.({ target: { value: "54" } } as React.ChangeEvent<HTMLInputElement>);
    expect(view.setForm).toHaveBeenCalledOnce();
    expect(field === "term" ? view.saved().termYears : view.saved().amortizationYears).toBe(4.5);
    if (field === "term") expect(view.saved().termMonths).toBe(54);
    inputs.clear();
    renderForm(view.saved());
    expect(inputs.get(field)?.value).toBe(54);
  });

  it("keeps explicit term months when reopening an existing lease", () => {
    renderForm(fixture({ termYears: 4.083333, termMonths: 49, amortizationYears: 4.083333 }));
    expect(inputs.get("term")?.value).toBe(49);
    expect(inputs.get("amort")?.value).toBe(49);
  });

  it("keeps supported years, months and payment units selectable", () => {
    renderForm(fixture({ paymentFrequency: "bi-weekly" }));
    const durations = selectors.filter(s => s.value === "months");
    expect(durations).toHaveLength(2);
    for (const control of durations) {
      // SelectContent is portalled, so inspect the elements supplied to the real selector.
      expect(optionValues(control.children)).toEqual(["years", "months", "periods"]);
    }
  });

  it.each([
    [5, "years", 5], [4.5, "months", 54], [49 / 12, "months", 49],
  ])("leaves loan defaults unchanged for %s stored years", (years, unit, value) => {
    renderForm(fixture({ isCapitalLease: false, termYears: years as number, amortizationYears: years as number }), "loan");
    expect(inputs.get("term")?.value).toBe(value);
    expect(inputs.get("amort")?.value).toBe(value);
    expect(selectors.filter(s => s.value === unit)).toHaveLength(2);
  });

  it("preserves imported loan month defaults", () => {
    renderForm(fixture({ isCapitalLease: false, ...importedLoanDurations({ termMonths: 60, amortizationMonths: 120 }) }), "loan");
    expect(inputs.get("term")?.value).toBe(60);
    expect(inputs.get("amort")?.value).toBe(120);
    expect(selectors.filter(s => s.value === "months")).toHaveLength(2);
  });

  it("retains payment-based defaults for non-monthly fractional-year loans", () => {
    renderForm(fixture({
      isCapitalLease: false, paymentFrequency: "bi-weekly",
      termYears: 105 / 26, amortizationYears: 105 / 26,
    }), "loan");
    expect(inputs.get("term")?.value).toBe(105);
    expect(inputs.get("amort")?.value).toBe(105);
    expect(selectors.filter(s => s.value === "periods")).toHaveLength(2);
  });

  it("retains the assessed read-only month summary instead of adding editable durations", () => {
    const view = renderForm(fixture({ termMonths: 54, termYears: 4.5 }), "capital_lease", true);
    expect(view.html).toContain("54 months");
    expect(inputs.has("term")).toBe(false);
    expect(inputs.has("amort")).toBe(false);
    expect(view.setForm).not.toHaveBeenCalled();
  });

  it("explains the month default and unchanged useful-life units in help", () => {
    const help = HELP_TOPICS.find(t => t.id === "loans-leases")!.body.join(" ");
    expect(help).toContain("5 years displays as 60 months");
    expect(help).toContain("Economic useful life remains in years");
  });
});
