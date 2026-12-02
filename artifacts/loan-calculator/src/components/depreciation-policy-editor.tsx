import { useMemo, useState } from "react";
import {
  useGetDepreciationPolicies,
  useAdoptClientDepreciationPolicy,
  useAdoptAssetPolicy,
  getGetDepreciationPoliciesQueryKey,
  type Loan,
  type ClientDepreciationPolicy,
  type DepreciationPolicyMethod,
  type DepreciationPolicyConvention,
} from "@workspace/api-client-react";
import { queryClient } from "@/lib/queryClient";
import { toast } from "@/hooks/use-toast";
import { getErrorMessage } from "@/lib/errors";
import { formatCurrency } from "@/lib/format";
import { assetSupport } from "@/lib/asset-support";
import { leaseOwnershipExplanation } from "@/lib/asset-policy-presentation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AlertTriangle, History, Save } from "lucide-react";

export const CONVENTION_LABELS: Record<DepreciationPolicyConvention, string> = {
  months_including_in_service: "Monthly, including in-service month (existing app convention)",
  actual_days: "Actual days in service",
  half_year: "Half-year rule in year of acquisition",
  full_year: "Full year in year of acquisition",
};
const METHOD_LABELS: Record<DepreciationPolicyMethod, string> = {
  straight_line: "Straight-line",
  declining_balance: "Declining balance",
};

type PolicyDraft = {
  method: DepreciationPolicyMethod;
  usefulLifeYears: string;
  decliningRate: string;
  salvage: string;
  convention: DepreciationPolicyConvention;
};

/** Blank string stays null; never coerced to zero. */
function num(v: string): number | null {
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

function NumField({ id, label, value, onChange, hint, disabled, step = "0.01" }: { id: string; label: string; value: string; onChange: (v: string) => void; hint?: string; disabled?: boolean; step?: string }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <Input id={id} data-testid={`input-${id}`} type="number" inputMode="decimal" step={step} value={value} disabled={disabled}
        placeholder="Blank (not entered)" onChange={(e) => onChange(e.target.value)} className="h-8 font-mono text-sm" aria-describedby={hint ? `${id}-hint` : undefined} />
      {hint && <p id={`${id}-hint`} className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function PolicyFields({ prefix, draft, set, disabled }: { prefix: string; draft: PolicyDraft; set: (p: Partial<PolicyDraft>) => void; disabled?: boolean }) {
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      <div className="space-y-1">
        <Label htmlFor={`${prefix}-method`} className="text-xs">Method</Label>
        <select id={`${prefix}-method`} data-testid={`select-${prefix}-method`} disabled={disabled} value={draft.method}
          onChange={(e) => set({ method: e.target.value as DepreciationPolicyMethod })}
          className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm">
          {Object.entries(METHOD_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>
      {draft.method === "straight_line" ? (
        <NumField id={`${prefix}-life`} label="Useful life (years)" value={draft.usefulLifeYears} onChange={(v) => set({ usefulLifeYears: v })} disabled={disabled} step="0.25" />
      ) : (
        <NumField id={`${prefix}-rate`} label="Declining rate (%)" value={draft.decliningRate} onChange={(v) => set({ decliningRate: v })} disabled={disabled} />
      )}
      <NumField id={`${prefix}-salvage`} label="Salvage value" value={draft.salvage} onChange={(v) => set({ salvage: v })} disabled={disabled} hint="Enter 0 explicitly if none." />
      <div className="col-span-2 space-y-1 md:col-span-4">
        <Label htmlFor={`${prefix}-convention`} className="text-xs">Convention</Label>
        <select id={`${prefix}-convention`} data-testid={`select-${prefix}-convention`} disabled={disabled} value={draft.convention}
          onChange={(e) => set({ convention: e.target.value as DepreciationPolicyConvention })}
          aria-describedby={`${prefix}-convention-description`}
          className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
          {Object.entries(CONVENTION_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <p id={`${prefix}-convention-description`} className="text-xs text-muted-foreground">{CONVENTION_LABELS[draft.convention]}</p>
      </div>
    </div>
  );
}

function policyErrors(d: PolicyDraft): string[] {
  const e: string[] = [];
  if (d.method === "straight_line") {
    const l = num(d.usefulLifeYears);
    if (l === null || l <= 0 || l > 200) e.push("Useful life must be greater than 0 and at most 200 years.");
  } else {
    const r = num(d.decliningRate);
    if (r === null || r <= 0 || r > 100) e.push("Declining rate must be greater than 0 and at most 100%.");
  }
  const s = num(d.salvage);
  if (s === null || s < 0) e.push("Salvage is required; enter 0 explicitly when there is none.");
  return e;
}
function policyPayload(d: PolicyDraft) {
  return {
    method: d.method,
    usefulLifeYears: d.method === "straight_line" ? num(d.usefulLifeYears) : null,
    decliningRate: d.method === "declining_balance" ? num(d.decliningRate) : null,
    salvage: num(d.salvage) as number,
    convention: d.convention,
  };
}

/** Client-level append-only templates. Selecting one only prefills the asset form. */
function ClientTemplates({ clientId, canWrite, onSelect }: { clientId: string; canWrite: boolean; onSelect: (p: ClientDepreciationPolicy) => void }) {
  const { data: policies, isLoading, isError, refetch } = useGetDepreciationPolicies(clientId);
  const adopt = useAdoptClientDepreciationPolicy();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [source, setSource] = useState("");
  const [draft, setDraft] = useState<PolicyDraft>({ method: "straight_line", usefulLifeYears: "", decliningRate: "", salvage: "", convention: "months_including_in_service" });
  const latestVersion = useMemo(() => (policies ?? []).reduce((m, p) => Math.max(m, p.version), 0), [policies]);
  const errs = [...policyErrors(draft), ...(label.trim() ? [] : ["Label is required."]), ...(source.trim() ? [] : ["Source reference is required."])];

  const submit = () => {
    adopt.mutate({ id: clientId, data: { expectedVersion: latestVersion, label: label.trim(), sourceReference: source.trim(), ...policyPayload(draft) } }, {
      onSuccess: (list) => {
        queryClient.setQueryData(getGetDepreciationPoliciesQueryKey(clientId), list);
        queryClient.invalidateQueries({ predicate: q => typeof q.queryKey[0] === "string" && q.queryKey[0].endsWith("/reconciliation") });
        toast({ title: "Client template appended", description: `${label.trim()} recorded as a new version.` });
        setOpen(false); setLabel(""); setSource("");
      },
      onError: (err) => toast({ title: "Template not saved", description: getErrorMessage(err), variant: "destructive" }),
    });
  };

  return (
    <section aria-labelledby={`tpl-${clientId}`} className="rounded-md border bg-muted/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <h4 id={`tpl-${clientId}`} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Client policy templates (prefill only)</h4>
        {canWrite && <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setOpen(!open)} data-testid="button-toggle-template-form">{open ? "Close" : "Append template version"}</Button>}
      </div>
      {isLoading ? <div className="mt-2 h-6 animate-pulse rounded bg-muted" /> : isError ? (
        <p className="mt-2 text-xs text-destructive">Templates failed to load. <button className="underline" onClick={() => refetch()}>Retry</button></p>
      ) : (policies ?? []).length === 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">No client templates recorded. Asset policies can still be adopted directly from evidence.</p>
      ) : (
        <ul className="mt-2 divide-y text-xs">
          {[...(policies ?? [])].sort((a, b) => b.version - a.version).map((p) => (
            <li key={p.version} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
              <span className="font-mono text-muted-foreground">v{p.version}</span>
              <span className="font-medium">{p.label}</span>
              <span>{METHOD_LABELS[p.method]} {p.method === "straight_line" ? `${p.usefulLifeYears ?? "?"} yrs` : `${p.decliningRate ?? "?"}%`}</span>
              <span className="text-muted-foreground">{CONVENTION_LABELS[p.convention]}</span>
              <span className="text-muted-foreground truncate max-w-[18rem]" title={p.sourceReference}>Source: {p.sourceReference}</span>
              <span className="text-muted-foreground">{p.adoptedBy}, {new Date(p.adoptedAt).toLocaleDateString()}</span>
              <Button size="sm" variant="outline" className="ml-auto h-6 text-[11px]" onClick={() => onSelect(p)} data-testid={`button-prefill-template-${p.version}`}>Prefill asset form</Button>
            </li>
          ))}
        </ul>
      )}
      {open && canWrite && (
        <div className="mt-3 space-y-3 border-t pt-3">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1"><Label htmlFor="tpl-label" className="text-xs">Label</Label><Input id="tpl-label" data-testid="input-template-label" className="h-8" value={label} maxLength={150} onChange={(e) => setLabel(e.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor="tpl-source" className="text-xs">Source reference</Label><Input id="tpl-source" data-testid="input-template-source" className="h-8" value={source} maxLength={1000} onChange={(e) => setSource(e.target.value)} /></div>
          </div>
          <PolicyFields prefix="tpl" draft={draft} set={(p) => setDraft({ ...draft, ...p })} />
          {errs.length > 0 && <ul className="text-[11px] text-amber-700">{errs.map((e) => <li key={e}>{e}</li>)}</ul>}
          <Button size="sm" disabled={errs.length > 0 || adopt.isPending} onClick={submit} data-testid="button-append-template">{adopt.isPending ? "Appending..." : `Append as v${latestVersion + 1}`}</Button>
        </div>
      )}
    </section>
  );
}

function seedFromLoan(loan: Loan, yearEnd: string) {
  // Defaults come from the adoption effective at this reporting date, not a later-dated one.
  const last = [...(loan.assetPolicyAdoptions ?? [])].filter((a) => a.effectiveYearEnd <= yearEnd).sort((a, b) => b.version - a.version)[0];
  if (last) {
    return {
      inServiceDate: last.inServiceDate, cost: str(last.cost), landCost: str(last.landCost), assetKey: last.assetKey, sourceReference: last.sourceReference, rationale: "",
      policy: { method: last.method, usefulLifeYears: str(last.usefulLifeYears), decliningRate: str(last.decliningRate), salvage: str(last.salvage), convention: last.convention } as PolicyDraft,
    };
  }
  const method: DepreciationPolicyMethod = loan.collateralMethod === "declining_balance" ? "declining_balance" : "straight_line";
  return {
    inServiceDate: loan.collateralInServiceDate ?? (loan.isCapitalLease ? loan.startDate : ""),
    // Seeded from asset/collateral evidence only; never from the liability balance after payment.
    cost: loan.collateralType === "land" && !loan.isCapitalLease ? "0" : str(loan.isCapitalLease ? loan.assetCost : loan.collateralDepreciableCost),
    landCost: str(loan.collateralLandCost),
    assetKey: "",
    sourceReference: loan.fileReference ?? loan.sourceDocumentName ?? "",
    rationale: "",
    policy: {
      method,
      usefulLifeYears: str(loan.isCapitalLease && !loan.transferOfOwnership && !loan.bargainPurchaseOption && !loan.leaseChanges?.some(c => c.kind === "buyout" && c.ownership === "owned" && c.effectiveDate <= yearEnd) ? (loan.termMonths ?? loan.termYears * 12) / 12 : loan.collateralUsefulLifeYears ?? loan.assetUsefulLife),
      decliningRate: str(loan.collateralDecliningRate),
      salvage: loan.collateralType === "land" && !loan.isCapitalLease ? "0" : str(loan.collateralSalvageValue),
      convention: "months_including_in_service",
    } as PolicyDraft,
  };
}

export function DepreciationPolicyEditor({ loan, clientId, yearEnd, canWrite, onAdopted }: { loan: Loan; clientId: string; yearEnd: string; canWrite: boolean; onAdopted: (loan: Loan) => void }) {
  const seed = useMemo(() => seedFromLoan(loan, yearEnd), [loan, yearEnd]);
  const [inServiceDate, setInServiceDate] = useState(seed.inServiceDate);
  const [cost, setCost] = useState(seed.cost);
  const [landCost, setLandCost] = useState(seed.landCost);
  const [assetKey, setAssetKey] = useState(seed.assetKey);
  const [sourceReference, setSourceReference] = useState(seed.sourceReference);
  const [rationale, setRationale] = useState("");
  const [policy, setPolicy] = useState<PolicyDraft>(seed.policy);
  const [templateVersion, setTemplateVersion] = useState<number | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const adopt = useAdoptAssetPolicy();
  const support = useMemo(() => assetSupport(loan, yearEnd), [loan, yearEnd]);
  const history = [...(loan.assetPolicyAdoptions ?? [])].sort((a, b) => b.version - a.version);
  const expectedVersion = history[0]?.version ?? 0;
  const leaseTermYears = loan.termMonths ? loan.termMonths / 12 : loan.termYears;

  const errs = [
    ...policyErrors(policy).filter(e => !(loan.collateralType === "land" && !loan.isCapitalLease && e.startsWith("Useful life"))),
    ...(/^\d{4}-\d{2}-\d{2}$/.test(inServiceDate) ? [] : ["In-service date is required."]),
    ...(num(cost) !== null && (num(cost) as number) >= 0 ? [] : ["Cost is required."]),
    ...(num(landCost) !== null && (num(landCost) as number) >= 0 ? [] : ["Land cost is required; enter 0 explicitly when no land is included."]),
    ...(assetKey.trim() ? [] : ["Asset key is required (same key across agreements = counted once)."]),
    ...(sourceReference.trim() ? [] : ["Source reference is required."]),
    ...(rationale.trim() ? [] : ["Rationale is required."]),
  ];

  const submit = () => {
    setApiError(null);
    adopt.mutate({ id: loan.id, data: {
      expectedVersion, inServiceDate, cost: num(cost) as number, landCost: num(landCost) as number,
      assetKey: assetKey.trim(), sourceReference: sourceReference.trim(), rationale: rationale.trim(),
      clientPolicyVersion: templateVersion, ...policyPayload(policy),
    } }, {
      onSuccess: (updated) => { toast({ title: "Asset policy adopted", description: `Applies from ${yearEnd} onward. Prior reporting dates unchanged.` }); setRationale(""); onAdopted(updated); },
      onError: (err) => { const m = getErrorMessage(err); setApiError(m); toast({ title: "Policy not adopted", description: m, variant: "destructive" }); },
    });
  };

  const fmt = (v: number | null) => (v === null ? <span className="text-muted-foreground italic">blank</span> : formatCurrency(v));

  return (
    <div className="space-y-4 text-sm">
      <div className="grid grid-cols-2 gap-2 rounded-md border bg-card p-3 md:grid-cols-6">
        {([["Cost", support.cost], ["Land", support.landCost], ["Prior NBV", support.priorNbv], ["Depreciation", support.depreciation], ["Accumulated", support.accumulated], ["NBV at " + yearEnd, support.nbv]] as [string, number | null][]).map(([l, v]) => (
          <div key={l}><div className="text-[11px] uppercase tracking-wide text-muted-foreground">{l}</div><div className="font-mono" data-testid={`text-asset-${l.split(" ")[0].toLowerCase()}`}>{fmt(v)}</div></div>
        ))}
        <div className="col-span-2 text-xs text-muted-foreground md:col-span-6">Current policy: {support.policyLabel}{support.assetKey ? ` | Asset key ${support.assetKey}` : ""}</div>
        {loan.isCapitalLease && <div className="col-span-2 text-xs md:col-span-6">
          Prior leased NBV: {fmt(support.priorReportingNbv)} | Current leased NBV: {fmt(support.reportingNbv)}.
          {!support.leasedNbvEligible && " Excluded from leased-NBV reporting after the confirmed buyout. Any retained asset NBV and depreciation above are owned-asset support, not leased NBV. Recorded security is unchanged."}
        </div>}
        {support.issues.length > 0 && <ul className="col-span-2 space-y-0.5 text-xs text-amber-700 md:col-span-6">{support.issues.map((i) => <li key={i} className="flex gap-1"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{i}</li>)}</ul>}
      </div>

      {support.rows.length > 0 && (
        <div className="overflow-x-auto">
          <p className="mb-2 text-xs text-muted-foreground">Calculation under the basis applicable to this Year-End File, illustrated from the in-service date. Prior reviewed balances retain their original policy versions; deliberate reassessment effects are separate from annual depreciation.</p>
          <table className="w-full min-w-[640px] text-xs [&_td]:px-2 [&_th]:px-2">
            <caption className="sr-only">Depreciation roll-forward</caption>
            <thead><tr className="border-b text-left text-muted-foreground"><th className="py-1 pr-2 font-medium">Fiscal year</th><th className="py-1 text-right font-medium">Opening NBV</th><th className="py-1 text-right font-medium">Depreciation</th><th className="py-1 text-right font-medium">Accumulated</th><th className="py-1 text-right font-medium">Closing NBV</th></tr></thead>
            <tbody className="font-mono">{support.rows.map((r) => <tr key={r.fiscalYear} className="border-b border-border/50"><td className="py-1 pr-2">{r.fiscalYear}</td><td className="text-right">{formatCurrency(r.openingNbv)}</td><td className="text-right">{formatCurrency(r.depreciation)}</td><td className="text-right">{formatCurrency(r.accumulated)}</td><td className="text-right">{formatCurrency(r.closingNbv)}</td></tr>)}</tbody>
          </table>
        </div>
      )}

      {loan.isCapitalLease && (
        <div className="rounded-md border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900 dark:bg-sky-950/30 dark:text-sky-100">
          <p><strong>Economic life (asset evidence):</strong> {loan.assetUsefulLife ? `${loan.assetUsefulLife} years` : "not recorded"} | <strong>Lease term:</strong> {leaseTermYears} years</p>
          <p className="mt-1">{leaseOwnershipExplanation(loan, yearEnd)}</p>
        </div>
      )}

      <ClientTemplates clientId={clientId} canWrite={canWrite} onSelect={(p) => {
        setPolicy({ method: p.method, usefulLifeYears: str(p.usefulLifeYears), decliningRate: str(p.decliningRate), salvage: str(p.salvage), convention: p.convention });
        setTemplateVersion(p.version);
        toast({ title: `Prefilled from template v${p.version}`, description: "Review and choose Adopt to apply. Nothing has changed yet." });
      }} />

      {canWrite ? (
        <fieldset className="space-y-3 rounded-md border p-3">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Adopt asset policy for this agreement</legend>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <div className="space-y-1"><Label htmlFor={`isd-${loan.id}`} className="text-xs">In-service date</Label><Input id={`isd-${loan.id}`} data-testid="input-in-service-date" type="date" className="h-8" value={inServiceDate} onChange={(e) => setInServiceDate(e.target.value)} /></div>
            <NumField id={`cost-${loan.id}`} label="Asset cost" value={cost} onChange={setCost} hint="From asset evidence, not the liability." />
            <NumField id={`land-${loan.id}`} label="Land cost" value={landCost} onChange={setLandCost} hint="Enter 0 explicitly if none." />
            <div className="space-y-1"><Label htmlFor={`key-${loan.id}`} className="text-xs">Asset key</Label><Input id={`key-${loan.id}`} data-testid="input-asset-key" className="h-8 font-mono" maxLength={150} value={assetKey} onChange={(e) => setAssetKey(e.target.value)} aria-describedby={`key-${loan.id}-hint`} /><p id={`key-${loan.id}-hint`} className="text-[11px] text-muted-foreground">Same key on shared collateral = counted once.</p></div>
          </div>
          <PolicyFields prefix={`asset-${loan.id}`} draft={policy} set={(p) => { setPolicy({ ...policy, ...p }); }} />
          {templateVersion !== null && <p className="text-xs text-muted-foreground">Prefilled from client template v{templateVersion}. <button className="underline" onClick={() => setTemplateVersion(null)}>Detach</button></p>}
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1"><Label htmlFor={`src-${loan.id}`} className="text-xs">Source reference</Label><Input id={`src-${loan.id}`} data-testid="input-policy-source" className="h-8" maxLength={1000} value={sourceReference} onChange={(e) => setSourceReference(e.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor={`rat-${loan.id}`} className="text-xs">Rationale</Label><Textarea id={`rat-${loan.id}`} data-testid="input-policy-rationale" rows={2} maxLength={3000} value={rationale} onChange={(e) => setRationale(e.target.value)} /></div>
          </div>
          {errs.length > 0 && <ul className="text-[11px] text-amber-700" aria-live="polite">{errs.map((e) => <li key={e}>{e}</li>)}</ul>}
          {apiError && <div role="alert" className="rounded border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">{apiError}</div>}
          <div className="flex items-center gap-3">
            <Button size="sm" className="gap-1.5" disabled={errs.length > 0 || adopt.isPending} onClick={submit} data-testid="button-adopt-asset-policy"><Save className="h-3.5 w-3.5" aria-hidden="true" />{adopt.isPending ? "Adopting..." : "Adopt policy"}</Button>
            <span className="text-[11px] text-muted-foreground">Applies to {yearEnd} and later reporting dates only. Client defaults are never applied automatically.</span>
          </div>
        </fieldset>
      ) : <p className="text-xs text-muted-foreground">Read-only access: policy adoption is unavailable.</p>}

      <section aria-label="Adoption history">
        <h4 className="mb-1 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><History className="h-3.5 w-3.5" aria-hidden="true" />Adoption history</h4>
        {history.length === 0 ? <p className="text-xs text-muted-foreground">No asset policy adopted. The application uses the existing monthly convention (months including in-service month) from collateral fields.</p> : (
          <ul className="divide-y text-xs">{history.map((h) => (
            <li key={h.version} className="grid gap-1 py-1.5 md:grid-cols-[3rem_1fr]">
              <span className="font-mono text-muted-foreground">v{h.version}</span>
              <span>Effective {h.effectiveYearEnd} | {METHOD_LABELS[h.method]} {h.method === "straight_line" ? `${h.usefulLifeYears} yrs` : `${h.decliningRate}%`} | {CONVENTION_LABELS[h.convention]} | Cost {formatCurrency(h.cost)}, land {formatCurrency(h.landCost)}, salvage {formatCurrency(h.salvage)} | Key <span className="font-mono">{h.assetKey}</span>{h.clientPolicyVersion != null ? ` | template v${h.clientPolicyVersion}` : ""}<br /><span className="text-muted-foreground">{h.sourceReference} | {h.rationale} | {h.adoptedBy}, {new Date(h.adoptedAt).toLocaleString()}</span></span>
            </li>))}</ul>
        )}
      </section>
    </div>
  );
}
