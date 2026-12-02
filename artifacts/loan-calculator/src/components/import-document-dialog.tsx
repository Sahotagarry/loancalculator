import { interestMethods, leaseEndingTreatmentLabel, type InterestMethod, type LeaseEndingTerms } from "@workspace/amortization";
import { useRef, useState } from "react";
import { useImportDocument, type DocumentImportResult } from "@workspace/api-client-react";
import {
  Dialog,
  DialogContent,
  DialogBody,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Link } from "wouter";
import { toast } from "@/hooks/use-toast";
import { getErrorMessage } from "@/lib/errors";
import { Checkbox } from "@/components/ui/checkbox";
import { FileUp, FileText, Loader2, Landmark, Receipt, HelpCircle, Settings, AlertTriangle, Layers } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import { canPersistImportedEvents, type ConfirmedImportEvent } from "@/lib/import-events";
import { durationLabel, validImportMonths } from "@/lib/import-durations";
import { Input } from "@/components/ui/input";
import { LeaseReviewDetails } from "./lease-review-details";

type FieldRow = { label: string; value: string | null; optional?: boolean };

function fmtMoney(v: number | null | undefined): string | null {
  return v == null ? null : formatCurrency(v);
}
function fmtNum(v: number | null | undefined, suffix = ""): string | null {
  return v == null ? null : `${v}${suffix}`;
}
function fmtBool(v: boolean | null | undefined): string | null {
  return v == null ? null : v ? "Yes" : "No";
}
function fmtText(v: string | null | undefined): string | null {
  return v == null || v === "" ? null : v;
}

export function buildFieldRows(result: DocumentImportResult): FieldRow[] {
  if (result.classification === "loan") {
    const f = result.loan;
    return [
      { label: "Loan name", value: fmtText(f?.name) },
      { label: "Loan/Lease No.", value: fmtText(f?.agreementNumber), optional: true },
      { label: "Lender", value: fmtText(f?.lender) },
      { label: "Principal", value: fmtMoney(f?.principal) },
      { label: "Down payment", value: fmtMoney(f?.downPayment), optional: true },
      { label: "Interest rate", value: fmtNum(f?.interestRate, "%") },
      { label: "Amortization", value: durationLabel(f?.amortizationMonths, f?.amortizationQuote) },
      { label: "Term", value: durationLabel(f?.termMonths, f?.termQuote) },
      { label: "Start date", value: fmtText(f?.startDate) },
      { label: "Payment frequency", value: fmtText(f?.paymentFrequency ?? null) },
      { label: "Payment timing", value: fmtText(f?.paymentTiming ?? null) },
      { label: "Grace term treatment", value: fmtText(f?.graceTermMode ?? null) },
      { label: "Interest calculation", value: f?.interestMethod ? `${interestMethods[f.interestMethod].label} · “${f.interestMethodQuote}”` : `Default: Daily · 365-day year (not confirmed by the document)${f?.interestMethodQuote ? ` · “${f.interestMethodQuote}”` : ""}` },
      { label: "First payment date", value: fmtText(f?.firstPaymentDate) , optional: true },
      { label: "Semi-monthly first due day", value: fmtNum(f?.semiMonthlyFirstDueDay), optional: f?.paymentFrequency !== "semi-monthly" },
      { label: "Semi-monthly second due day", value: fmtNum(f?.semiMonthlySecondDueDay), optional: f?.paymentFrequency !== "semi-monthly" },
      { label: "Payment amount", value: fmtMoney(f?.paymentAmount) },
      { label: "Interest-only period", value: fmtNum(f?.interestOnlyMonths, " months"), optional: true },
      { label: "Payment grace period", value: fmtNum(f?.graceMonths, " months"), optional: true },
      {
        label: "Interest during grace",
        value: fmtText(
          f?.graceMonths ? (f?.graceInterestTreatment === "none" ? "Interest-free" : "Capitalized onto balance") : null,
        ),
        optional: true,
      },
      { label: "Balloon payment", value: fmtMoney(f?.balloonPayment), optional: true },
      { label: "Security / collateral", value: fmtText(f?.securityDescription) },
    ];
  }
  if (result.classification === "master_agreement") {
    const m = result.masterAgreement;
    return [
      { label: "Lender", value: fmtText(m?.lender) },
      { label: "Description", value: fmtText(m?.description), optional: true },
      { label: "Overall facility limit", value: fmtMoney(m?.facilityLimit), optional: true },
      { label: "Security / collateral", value: fmtText(m?.securityDescription) },
      { label: "Covenants", value: fmtText(m?.covenantDescription), optional: true },
    ];
  }
  if (result.classification === "lease") {
    const f = result.lease;
    const commencement = (f?.leaseEndingTerms as LeaseEndingTerms | undefined)?.commencement;
    const ending = f?.leaseEndingTerms as LeaseEndingTerms | undefined;
    return [
      { label: "Lease name", value: fmtText(f?.name) },
      { label: "Loan/Lease No.", value: fmtText(f?.agreementNumber), optional: true },
      { label: "Lessor", value: fmtText(f?.lessor) },
      { label: "Asset", value: fmtText(f?.assetDescription) },
      { label: "Asset type", value: fmtText(f?.assetType ?? null) },
      { label: !f?.startDate && commencement?.basis === "inferred" && !commencement.confirmed ? "Proposed start date — confirm" : "Start date",
        value: fmtText(f?.startDate || commencement?.date || null) },
      ...(!f?.startDate && commencement?.basis === "inferred" ? [
        { label: "Start date basis", value: commencement.source },
      ] : []),
      { label: "Term", value: durationLabel(f?.termMonths, f?.termQuote) },
      { label: "Monthly payment", value: fmtMoney(f?.monthlyPayment) },
      { label: "Down payment", value: fmtMoney(f?.downPayment), optional: true },
      { label: "Interest rate", value: fmtNum(f?.interestRate, "%") },
      { label: f?.fieldNotes?.fairValue?.startsWith("Proposed fair value based on stated asset cost:") ? "Proposed fair value — confirm" : "Fair value", value: fmtMoney(f?.fairValue) },
      ...(f?.fieldNotes?.fairValue?.startsWith("Proposed fair value based on stated asset cost:") ? [
        { label: "Fair value basis", value: f.fieldNotes.fairValue },
      ] : []),
      { label: "Economic life", value: fmtNum(f?.economicLifeYears, " years") },
      ...(!ending || ["optional_purchase", "bargain_purchase"].includes(ending.kind)
        ? [{ label: "Purchase option amount", value: fmtMoney(f?.buyoutAmount), optional: true }] : []),
      ...(ending?.suggestedTreatment ? [{
        label: "Best assessment — confirm",
        value: `Likely: ${leaseEndingTreatmentLabel(ending.suggestedTreatment.kind)}. ${ending.suggestedTreatment.reason}`,
      }] : []),
      { label: ending?.suggestedTreatment ? "Confirmed ending terms" : "Ending terms to review", value: ending ? leaseEndingTreatmentLabel(ending.kind) : null },
      { label: ending?.kind === "guaranteed_residual" ? "Guaranteed end-of-term value" : "End-of-term amount", value: fmtMoney(f?.leaseEndingTerms?.amount as number | null) },
      { label: "Ending evidence", value: fmtText(f?.leaseEndingTerms?.source as string | null) },
      { label: "Calculated basis", value: fmtText(f?.leaseEndingTerms?.explanation as string | null), optional: true },
      { label: "Ownership transfers", value: fmtBool(f?.transferOfOwnership) },
      { label: "Bargain purchase option", value: fmtBool(f?.bargainPurchaseOption) },
      { label: "Specialized asset", value: fmtBool(f?.specializedAsset) },
      { label: "Payments at start of period", value: fmtBool(f?.paymentAtBeginning) },
      { label: "Rentable area", value: fmtNum(f?.rentableSquareFeet, " sq ft"), optional: true },
      {
        label: "Rent schedule",
        value: f?.rentSteps?.length
          ? f.rentSteps
              .map((s) =>
                s.fromYear === s.toYear
                  ? `Yr ${s.fromYear}: ${fmtMoney(s.monthlyRent)}/mo`
                  : `Yrs ${s.fromYear}–${s.toYear}: ${fmtMoney(s.monthlyRent)}/mo`,
              )
              .join("; ")
          : null,
        optional: true,
      },
      { label: "Tenant improvement allowance", value: fmtMoney(f?.tenantImprovementAllowance), optional: true },
      { label: "Free rent period", value: fmtNum(f?.freeRentMonths, " months"), optional: true },
    ];
  }
  return [];
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fileId: string;
  onUseLoan: (result: DocumentImportResult, events: ConfirmedImportEvent[]) => void;
  onUseLease: (result: DocumentImportResult, initialStep: 0 | 1) => void;
  onUseMasterAgreement: (result: DocumentImportResult, facilityIndexes: number[]) => void;
}

export default function ImportDocumentDialog({ open, onOpenChange, fileId, onUseLoan, onUseLease, onUseMasterAgreement }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [result, setResult] = useState<DocumentImportResult | null>(null);
  const [settingsHint, setSettingsHint] = useState(false);
  const [selectedFacilities, setSelectedFacilities] = useState<Set<number>>(new Set());
  const [facilityReview, setFacilityReview] = useState<Record<number, { termMonths?: number; amortizationMonths?: number }>>({});
  const reviewedFacilities = (result?.facilities ?? []).map((f, i) => ({ ...f, ...facilityReview[i] }));
  const durationsReady = reviewedFacilities.every((f, i) => !selectedFacilities.has(i) ||
    (validImportMonths(f.termMonths) && validImportMonths(f.amortizationMonths)));
  const [timingConfirmed, setTimingConfirmed] = useState(false);
  const [eventsConfirmed, setEventsConfirmed] = useState(false);
  const [eventChoices, setEventChoices] = useState<ConfirmedImportEvent[]>([]);

  const importDoc = useImportDocument({
    mutation: {
      onSuccess: (data) => {
        setResult(data);
        setFacilityReview({});
        // Default to importing every facility found in a master agreement.
        setSelectedFacilities(new Set((data.facilities ?? []).map((_, i) => i)));
        setEventChoices((data.loan?.suggestedEvents ?? []).filter((e): e is ConfirmedImportEvent => !!e.treatment && !!e.classification).map((e) => ({ ...e })));
      },
      onError: (err) => {
        const message = getErrorMessage(err);
        setSettingsHint(/settings/i.test(message));
        toast({ title: "Couldn't read the document", description: message, variant: "destructive" });
      },
    },
  });

  const reset = () => {
    setSelected(null);
    setResult(null);
    setSettingsHint(false);
    setSelectedFacilities(new Set());
    setFacilityReview({});
    setTimingConfirmed(false);
    setEventsConfirmed(false);
    setEventChoices([]);
    if (inputRef.current) inputRef.current.value = "";
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const confidencePct = result ? Math.round(result.confidence * 100) : 0;
  const timingUncertain =
    result?.classification === "loan" &&
    (!result.loan?.paymentTiming ||
      !result.loan?.graceTermMode ||
      (result.loan?.paymentFrequency === "semi-monthly" &&
        (result.loan.semiMonthlyFirstDueDay == null || result.loan.semiMonthlySecondDueDay == null)));
  const suggestedEvents = result?.classification === "loan" ? result.loan?.suggestedEvents ?? [] : [];
  const eventsComplete = eventChoices.length === suggestedEvents.length && eventsConfirmed && eventChoices.every((event) => !!event.treatment && !!event.classification);
  const eventsReady = eventsComplete;
  const unresolvedRateFindings = result?.unresolvedRateFindings ?? [];

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent scrollable={result?.classification === "lease"} className="max-w-lg">
        <DialogHeader className={result?.classification === "lease" ? "shrink-0 pr-6" : undefined}>
          <DialogTitle className="font-display flex items-center gap-2">
            <FileUp className="h-5 w-5 text-primary" />
            Import from PDF
          </DialogTitle>
          <DialogDescription>
            Upload a loan or lease agreement (PDF). The document is read automatically and the
            details are used to prefill the form — you can review everything before saving.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className={result?.classification === "lease" ? undefined : "contents"}>
        {!result && (
          <div className="space-y-3 py-2">
            <input
              ref={inputRef}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(e) => setSelected(e.target.files?.[0] ?? null)}
            />
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={importDoc.isPending}
              onDragOver={(e) => {
                e.preventDefault();
                if (!importDoc.isPending) setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (importDoc.isPending) return;
                const file = e.dataTransfer.files?.[0];
                if (!file) return;
                const isPdf =
                  file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
                if (!isPdf) {
                  toast({
                    title: "Not a PDF",
                    description: "Please drop a PDF file (.pdf).",
                    variant: "destructive",
                  });
                  return;
                }
                setSelected(file);
              }}
              className={`w-full rounded-xl border-2 border-dashed transition-colors p-8 text-center cursor-pointer disabled:opacity-60 ${
                dragOver
                  ? "border-primary bg-primary/5"
                  : "border-muted-foreground/25 hover:border-primary/50"
              }`}
            >
              <FileText className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
              {selected ? (
                <p className="text-sm font-medium">{selected.name}</p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Click to choose a PDF file, or drag and drop it here (max 20 MB)
                </p>
              )}
            </button>
            {settingsHint && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2 flex items-center gap-2">
                <Settings className="h-4 w-4 shrink-0" />
                <span>
                  Azure credentials are missing. Enter them on the{" "}
                  <Link href="/settings" className="underline font-medium" onClick={() => handleOpenChange(false)}>
                    Settings page
                  </Link>{" "}
                  first.
                </span>
              </p>
            )}
          </div>
        )}

        {importDoc.isPending && (
          <div className="flex items-center gap-3 rounded-lg bg-muted/50 p-4 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Reading the document… this can take up to a minute.
          </div>
        )}

        {result && (
          <div className="space-y-3 py-2">
            <div className="rounded-lg border p-3 space-y-2 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Detected document type</span>
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  {result.classification === "loan" && <Landmark className="h-4 w-4 text-primary" />}
                  {result.classification === "lease" && <Receipt className="h-4 w-4 text-amber-600" />}
                  {result.classification === "master_agreement" && <Layers className="h-4 w-4 text-primary" />}
                  {result.classification === "other" && <HelpCircle className="h-4 w-4 text-muted-foreground" />}
                  {result.classification === "loan"
                    ? "Loan"
                    : result.classification === "lease"
                      ? "Lease"
                      : result.classification === "master_agreement"
                        ? "Master Financing Agreement"
                        : "Not a loan or lease"}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Confidence</span>
                <span className="font-semibold">{confidencePct}%</span>
              </div>
              {result.classification === "lease"
                ? <details className="border-t pt-2 text-xs"><summary className="cursor-pointer text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Why this was read as a lease</summary><p className="mt-1 text-muted-foreground">{result.reasoning}</p></details>
                : <p className="text-xs text-muted-foreground border-t pt-2">{result.reasoning}</p>}
            </div>
            {result.classification !== "other" && (() => {
              const rows = buildFieldRows(result);
              // Leases rarely state the interest rate or the asset's fair
              // value — the assessment wizard has tools for both, so show
              // guidance instead of a warning for those two.
              const leaseWizardFields = ["Interest rate", "Fair value"];
              const isLease = result.classification === "lease";
              const missing = rows.filter(
                (r) =>
                  r.value === null &&
                  !r.optional &&
                  !(isLease && leaseWizardFields.includes(r.label)),
              );
              const missingWizardFields = isLease
                ? rows.filter((r) => r.value === null && leaseWizardFields.includes(r.label))
                : [];
              return (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                    Extracted details — review before continuing
                  </p>
                  {(result.loan?.durationWarnings ?? result.lease?.durationWarnings ?? []).map(w => (
                    <p key={w} className="text-xs text-amber-800">{w}</p>
                  ))}
                  {isLease && (() => {
                    const f = result.lease;
                    const ending = f?.leaseEndingTerms as LeaseEndingTerms | undefined;
                    const c = ending?.commencement;
                    const date = f?.startDate || c?.date || null;
                    const facts: Array<[string, string, boolean]> = [
                      ["Asset", [f?.assetDescription, f?.assetType].filter(Boolean).join(" · ") || "Not found", !f?.assetDescription && !f?.assetType],
                      ["Start date", date ? `${date}${!f?.startDate && c && !c.confirmed ? " · proposed, confirm" : ""}` : "Not found", !date || (!f?.startDate && !!c && !c.confirmed)],
                      ["Term", f?.termMonths != null ? `${f.termMonths} months` : "Not found", f?.termMonths == null],
                      ["Rent", f?.monthlyPayment != null ? `${formatCurrency(f.monthlyPayment)}/mo${f.paymentAtBeginning ? " · in advance" : ""}` : "Not found", f?.monthlyPayment == null],
                      ["Fair value", f?.fairValue != null ? `${formatCurrency(f.fairValue)}${f.fieldNotes?.fairValue?.startsWith("Proposed fair value") ? " · proposed" : ""}` : "Not stated", false],
                      ["Ending", ending ? `${leaseEndingTreatmentLabel(ending.kind === "unresolved" && ending.suggestedTreatment ? ending.suggestedTreatment.kind : ending.kind)}${ending.amount != null ? ` · ${formatCurrency(ending.amount as number)}` : ""}${ending.kind === "unresolved" && ending.suggestedTreatment ? " · proposed, confirm" : ""}` : "Not found", !ending || ending.kind === "unresolved"],
                    ];
                    return <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-lg border bg-muted/20 p-3 text-sm" data-testid="lease-import-facts">
                      {facts.map(([k, v, warn]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className={`min-w-0 break-words font-medium ${warn ? "text-amber-800" : ""}`}>{v}</dd></div>)}
                    </dl>;
                  })()}
                  {isLease && <p className="text-xs text-muted-foreground">Next: classify under ASPE 3065. Imported details are not approved evidence; opening amounts follow classification.</p>}
                  {isLease ? <LeaseReviewDetails title="Details read from the agreement">
                    <dl className="space-y-2 text-sm">{rows.filter(r => !r.optional || r.value != null).map(r => <div key={r.label} className="grid grid-cols-1 gap-1 border-b pb-2 sm:grid-cols-2">
                      <dt className="text-muted-foreground">{r.label}</dt><dd className="break-words font-medium">{r.value ?? (r.optional ? "Not stated" : "Not found — verify in assessment")}</dd>
                    </div>)}</dl>
                  </LeaseReviewDetails> : <div className="rounded-lg border divide-y max-h-56 overflow-y-auto text-sm">
                    {rows.map((r) => (
                      <div key={r.label} className="flex items-center justify-between gap-3 px-3 py-1.5">
                        <span className="text-muted-foreground">{r.label}</span>
                        {r.value !== null ? (
                          <span className="font-medium text-right">{r.value}</span>
                        ) : r.optional ? (
                          <span className="text-xs text-muted-foreground">Not stated</span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5">
                            Not found
                          </span>
                        )}
                      </div>
                    ))}
                  </div>}
                  {isLease && Array.isArray(result.lease?.leaseEndingTerms?.issues) && result.lease.leaseEndingTerms.issues.length > 0 && <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                    <p className="font-semibold">Ending evidence needs review</p>
                    <ul className="list-disc pl-5">{result.lease.leaseEndingTerms.issues.map((issue, i) => <li key={i}>{String(issue)}</li>)}</ul>
                    <p>Resolve these in the lease assessment before approval.</p>
                  </div>}
                  {missing.length > 0 && (
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2 flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>
                        {missing.length} {missing.length === 1 ? "detail could not" : "details could not"} be confirmed
                        from this import ({missing.map((m) => m.label.toLowerCase()).join(", ")}).
                        Review any suggestions and the notes above, then confirm or complete these details in the next step.
                      </span>
                    </p>
                  )}
                  {missingWizardFields.length > 0 && (
                    <p className="text-xs text-muted-foreground bg-muted/50 border rounded-lg p-2 flex items-start gap-2">
                      <HelpCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>
                        This import did not establish the{" "}
                        {missingWizardFields.map((m) => m.label.toLowerCase()).join(" or ")} — that's
                        normal for leases. In the assessment you can use your company's incremental
                        borrowing rate (what you'd pay to borrow a similar amount), or the built-in
                        implicit rate calculator if you know the asset's value. For fair value, the
                        asset's purchase price or an appraisal works.
                      </span>
                    </p>
                  )}
                </div>
              );
            })()}
            {timingUncertain && (
              <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <Checkbox checked={timingConfirmed} onCheckedChange={(checked) => setTimingConfirmed(checked === true)} />
                <span>I confirm that payment timing, grace-term treatment, and any semi-monthly due days were not stated clearly. I will verify and complete these terms before saving.</span>
              </label>
            )}
            {unresolvedRateFindings.length > 0 && (
              <div className="space-y-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-950">
                <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="h-4 w-4" /> Required rate evidence</p>
                {unresolvedRateFindings.map((finding, index) => (
                  <p key={`${finding.observationDate}-${index}`}>
                    {finding.loanName ? `${finding.loanName}: ` : ""}{finding.reason} <span className="font-medium">{finding.action}</span>
                  </p>
                ))}
                <p>Do not use a zero or public fallback rate. Enter an evidenced positive opening contractual rate and complete the prime terms before saving.</p>
              </div>
            )}
            {suggestedEvents.length > 0 && (
              <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
                <p className="text-sm font-medium text-amber-950">Suggested extra principal payments</p>
                {suggestedEvents.map((event, index) => (
                  <div key={index} className="text-xs text-amber-900 grid grid-cols-1 sm:grid-cols-3 gap-1">
                    <span>{event.effectiveDate} · {formatCurrency(event.amount)} · {event.ordering === "before_scheduled_payment" ? "before" : "after"} payment</span>
                    <select value={eventChoices[index]?.treatment ?? ""} onChange={(e) => setEventChoices(prev => suggestedEvents.map((item, i) => ({ ...item, treatment: i === index ? e.target.value as ConfirmedImportEvent["treatment"] : prev[i]?.treatment, classification: prev[i]?.classification ?? item.classification } as ConfirmedImportEvent)))}><option value="">Treatment required</option><option value="keep_payment">Keep payment</option><option value="keep_maturity">Keep maturity</option></select>
                    <select value={eventChoices[index]?.classification ?? ""} onChange={(e) => setEventChoices(prev => suggestedEvents.map((item, i) => ({ ...item, treatment: prev[i]?.treatment ?? item.treatment, classification: i === index ? e.target.value as ConfirmedImportEvent["classification"] : prev[i]?.classification } as ConfirmedImportEvent)))}><option value="">Classification required</option><option value="ordinary">Ordinary</option><option value="agreement_change">Agreement change</option></select>
                  </div>
                ))}
                <label className="flex items-start gap-2 text-xs text-amber-950">
                  <Checkbox checked={eventsConfirmed} onCheckedChange={(checked) => setEventsConfirmed(checked === true)} />
                  <span>I reviewed these suggestions. I understand they are not saved automatically and I must explicitly confirm their treatment and classification when creating the loan.</span>
                </label>
                {eventChoices.some((event) => event.classification === "agreement_change") && <p className="text-xs font-medium text-amber-950">An agreement change will not be saved as an ordinary prepayment. Continue to create the loan, then complete the renewal/modification assessment.</p>}
              </div>
            )}
            {result.classification === "master_agreement" && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                  Facilities found — choose which to create
                </p>
                {(result.facilities ?? []).length === 0 && (
                  <p className="text-xs text-muted-foreground bg-muted/50 border rounded-lg p-2">
                    No individual term-debt facilities were found in this document. You can still
                    create the master agreement and add facilities later (e.g. from term sheets).
                  </p>
                )}
                <div className="rounded-lg border divide-y max-h-56 overflow-y-auto text-sm">
                  {(result.facilities ?? []).map((f, i) => (
                    <div key={i} className="flex items-start gap-3 px-3 py-2 hover:bg-muted/30">
                      <Checkbox
                        aria-label={`Select ${f.name ?? `Facility ${i + 1}`}`}
                        checked={selectedFacilities.has(i)}
                        onCheckedChange={(checked) => {
                          setSelectedFacilities((prev) => {
                            const next = new Set(prev);
                            if (checked) next.add(i);
                            else next.delete(i);
                            return next;
                          });
                        }}
                        className="mt-0.5"
                      />
                      <span className="flex-1 min-w-0">
                        <span className="font-medium block">{f.name ?? `Facility ${i + 1}`}</span>
                        <span className="text-xs text-muted-foreground block">
                          {[
                            f.principal != null ? formatCurrency(f.principal) : "Amount not stated",
                            f.interestRate != null ? `${f.interestRate}%` : null,
                            f.termMonths != null ? `Term: ${durationLabel(f.termMonths, f.termQuote)}` : null,
                            f.amortizationMonths != null ? `Amortization: ${durationLabel(f.amortizationMonths, f.amortizationQuote)}` : null,
                            f.startDate ?? null,
                            f.interestMethod ? `${interestMethods[f.interestMethod as InterestMethod].label}: “${f.interestMethodQuote}”` : "Daily · 365-day year (default, not confirmed)",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                        {selectedFacilities.has(i) && (f.durationWarnings ?? []).map(w =>
                          <span key={w} className="block text-xs text-amber-800">{w}</span>)}
                        {selectedFacilities.has(i) && (["termMonths", "amortizationMonths"] as const).map(key =>
                          f[key] == null && <label key={key} className="block mt-2 text-xs">
                            {key === "termMonths" ? "Reviewed term" : "Reviewed amortization"} (months)
                            <Input type="number" min={1} step={1} value={facilityReview[i]?.[key] ?? ""}
                              onChange={e => {
                                const v = e.target.value === "" ? undefined : Number(e.target.value);
                                setFacilityReview(prev => ({ ...prev, [i]: { ...prev[i], [key]: v } }));
                              }} />
                          </label>)}
                      </span>
                    </div>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground bg-muted/50 border rounded-lg p-2">
                  The master agreement is created with the shared terms above; each selected
                  facility becomes its own loan under it. Facilities inherit the master's lender
                  and security, and you can edit any facility afterwards (e.g. from a term sheet).
                </p>
              </div>
            )}
            {result.classification === "other" && (
              <p className="text-sm text-muted-foreground">
                This document doesn't look like a loan or lease agreement, so there's nothing to
                prefill. You can try a different PDF.
              </p>
            )}
          </div>
        )}

        </DialogBody>
        <DialogFooter className={result?.classification === "lease" ? "flex-col sm:flex-row sm:flex-wrap shrink-0 border-t pt-3 gap-2 [&>button]:h-auto [&>button]:min-h-11 [&>button]:whitespace-normal [&>button]:py-2" : "flex-col sm:flex-row gap-2"}>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
          {result?.classification === "other" && (
            <Button variant="secondary" onClick={reset}>
              Try Another PDF
            </Button>
          )}
          {!result && (
            <Button
              disabled={!selected || importDoc.isPending}
              onClick={() => {
                if (!selected) return;
                importDoc.mutate({ id: fileId, data: { file: selected } });
              }}
              className="gap-2"
            >
              {importDoc.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Reading…
                </>
              ) : (
                <>
                  <FileUp className="h-4 w-4" /> Read Document
                </>
              )}
            </Button>
          )}
          {result?.classification === "loan" && (
            <Button
              className="gap-2"
              disabled={(timingUncertain && !timingConfirmed) || (suggestedEvents.length > 0 && !eventsReady)}
              onClick={() => {
                onUseLoan(result, canPersistImportedEvents(eventChoices, true) ? eventChoices : []);
                handleOpenChange(false);
              }}
            >
              <Landmark className="h-4 w-4" /> Prefill Loan Form
            </Button>
          )}
          {result?.classification === "master_agreement" && (
            <Button
              className="gap-2"
              disabled={!durationsReady}
              onClick={() => {
                onUseMasterAgreement({ ...result, facilities: reviewedFacilities }, Array.from(selectedFacilities).sort((a, b) => a - b));
                handleOpenChange(false);
              }}
            >
              <Layers className="h-4 w-4" />
              Create Master Agreement
              {selectedFacilities.size > 0 && ` + ${selectedFacilities.size} ${selectedFacilities.size === 1 ? "Facility" : "Facilities"}`}
            </Button>
          )}
          {result?.classification === "lease" && (
            <>
            <Button
              variant="outline"
              onClick={() => {
                onUseLease(result, 0);
                handleOpenChange(false);
              }}
            >
              Review lease assessment steps
            </Button>
            <Button
              className="gap-2"
              onClick={() => {
                onUseLease(result, 1);
                handleOpenChange(false);
              }}
            >
              <Receipt className="h-4 w-4" /> Start lease assessment
            </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
