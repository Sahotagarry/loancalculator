import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Link, useRoute } from "wouter";
import {
  useGetReconciliation,
  useSaveReconciliation,
  useConfirmReconciliation,
  getGetReconciliationQueryKey,
  type ReconciliationState,
  type ReconciliationRowInput,
  type ReconciliationRowInputTreatment,
} from "@workspace/api-client-react";
import { queryClient } from "@/lib/queryClient";
import { useAuth } from "@/hooks/use-auth";
import { toast } from "@/hooks/use-toast";
import { getErrorMessage } from "@/lib/errors";
import { formatCurrency } from "@/lib/format";
import { buildReconciliation, defaultReconciliationInput, reconciliationKeyLabel, type ReconciliationSupportRow, type ReconciliationEntry } from "@/lib/reconciliation";
import { exportReconciliationPdf, exportReconciliationXlsx } from "@/lib/reconciliation-export";
import { withAssetComparative } from "@/lib/asset-support";
import { PageHeader } from "@/components/page-header";
import { DepreciationPolicyEditor } from "@/components/depreciation-policy-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, CircleDashed, ExternalLink, RefreshCw, Save, ShieldCheck } from "lucide-react";

const TREATMENTS: Record<ReconciliationRowInputTreatment, string> = {
  unresolved: "Unresolved",
  balance_reclassification: "Balance reclassification",
  payment_interest: "Payment / interest",
  depreciation: "Depreciation",
  new_recognition: "New recognition",
  settlement: "Settlement",
  already_recorded: "Already recorded",
  scope_difference: "Scope difference",
};

type Draft = { rows: Record<string, ReconciliationRowInput>; scopeExplanation: string };

function draftFromState(s: ReconciliationState): Draft {
  const rows: Record<string, ReconciliationRowInput> = {};
  for (const r of s.rows) rows[r.key] = r;
  return { rows, scopeExplanation: s.scopeExplanation };
}
function canonical(d: Draft) {
  return JSON.stringify({ rows: Object.keys(d.rows).sort().map((k) => d.rows[k]), s: d.scopeExplanation });
}
const ENTRY_METRICS: Record<string, string[]> = {
  balance_reclassification: ["current", "long_term"],
  payment_interest: ["current", "long_term", "interest"],
  depreciation: ["accumulated", "depreciation"],
  new_recognition: ["asset_cost", "current", "long_term"],
  settlement: ["current", "long_term", "interest", "settlement_cash"],
};

/** Concrete reason a nonzero difference produced no proposed entry. Mirrors proposeReconciliationEntries rules. */
function noEntryReason(row: ReconciliationSupportRow, input: ReconciliationRowInput, diff: number, entries: ReconciliationEntry[], peers: { row: ReconciliationSupportRow; input: ReconciliationRowInput; diff: number | null }[]): string | null {
  if (Math.abs(diff) < 0.005 || entries.some((e) => e.lines.some((l) => l.key === row.key))) return null;
  if (input.treatment === "unresolved") return "Treatment is Unresolved; choose a treatment.";
  if (input.treatment === "already_recorded") return "Marked Already recorded; no entry proposed by design. Explain where it was recorded.";
  if (input.treatment === "scope_difference") return "Marked Scope difference; no entry by design. Cover it in the scope explanation.";
  const missing = [!input.accountNumber.trim() && "account number", !input.accountName.trim() && "account name", !input.sourceReference.trim() && "source reference"].filter(Boolean);
  if (missing.length) return `Mapping incomplete: missing ${missing.join(", ")}.`;
  if (!ENTRY_METRICS[input.treatment]?.includes(row.metric)) return `${row.label} is not supported for ${TREATMENTS[input.treatment]}.`;
  if (["new_recognition", "settlement", "payment_interest"].includes(input.treatment) && !input.explanation.trim()) return "This treatment requires an explanation.";
  const set = peers.filter((p) => p.row.group === row.group && p.input.treatment === input.treatment && p.diff !== null && Math.abs(p.diff) >= 0.005 && p.input.accountNumber.trim() && p.input.accountName.trim() && p.input.sourceReference.trim());
  if (set.length < 2) return `No offsetting line in ${row.population} — ${row.lender} with the same treatment; an entry needs at least two mapped lines.`;
  if (set.some((p) => !ENTRY_METRICS[input.treatment].includes(p.row.metric))) return "Another line with this treatment has an unsupported metric.";
  if (input.treatment === "depreciation" && !set.some((p) => p.row.metric === "depreciation")) return "Depreciation treatment needs a depreciation expense line.";
  if (input.treatment === "payment_interest" && !set.some((p) => p.row.metric === "interest")) return "Payment / interest needs an interest line.";
  if (input.treatment === "new_recognition" && !set.some((p) => p.row.metric === "asset_cost" && (p.diff ?? 0) > 0 && p.input.amount === 0)) return "New recognition needs an asset cost line entered as explicit 0 in the engagement file.";
  if (input.treatment === "settlement" && !set.some((p) => p.row.metric === "settlement_cash" && (p.diff ?? 0) < 0 && p.input.amount === 0)) return "Settlement needs a settlement cash line entered as explicit 0.";
  const total = Math.round(set.reduce((t, p) => t + (p.diff ?? 0), 0) * 100) / 100;
  if (Math.abs(total) > 0.001) return `Differences with this treatment do not balance (net ${total.toFixed(2)}); no plug account is invented.`;
  if (new Set(set.map((p) => p.input.accountNumber.trim().toLowerCase())).size < 2) return "All lines map to the same account number; an entry needs distinct accounts.";
  return "No entry proposed; review mappings.";
}

const signed = (v: number | null) =>
  v === null ? <span className="italic text-muted-foreground">blank</span> : <span className={v < 0 ? "text-rose-700 dark:text-rose-400" : ""}>{v < 0 ? `(${formatCurrency(Math.abs(v))})` : formatCurrency(v)}</span>;

function Skeleton() {
  return (
    <div className="mx-auto max-w-[1600px] space-y-3 p-6" aria-busy="true" aria-label="Loading reconciliation">
      <div className="h-8 w-80 animate-pulse rounded bg-muted" />
      <div className="h-20 animate-pulse rounded bg-muted" />
      {Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-9 animate-pulse rounded bg-muted/70" />)}
    </div>
  );
}

export default function ReconciliationPage() {
  const [, params] = useRoute("/client/:id/file/:fileId/reconciliation");
  const clientId = params?.id ?? "";
  const fileId = params?.fileId ?? "";
  const { canWrite } = useAuth();
  const { data: state, isLoading, isError, error, refetch, isFetching } = useGetReconciliation(fileId, {
    query: { queryKey: getGetReconciliationQueryKey(fileId), staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: true, refetchInterval: 60_000 },
  });
  const save = useSaveReconciliation();
  const confirm = useConfirmReconciliation();

  const [draft, setDraft] = useState<Draft>({ rows: {}, scopeExplanation: "" });
  const [saved, setSaved] = useState<Draft>({ rows: {}, scopeExplanation: "" });
  const [expanded, setExpanded] = useState<string | null>(null);
  const [policyLoan, setPolicyLoan] = useState<string | null>(null);
  const [base, setBase] = useState<{ version: number; contextFingerprint: string } | null>(null);
  const initFor = useRef<string | null>(null);
  const busy = save.isPending || confirm.isPending;
  const locked = !canWrite || busy;
  const dirtyRef = useRef(false);
  const busyRef = useRef(false);
  busyRef.current = busy;

  // Load once per file; afterwards auto-sync newer server state only when there are no local edits.
  useEffect(() => {
    if (!state) return;
    const resync = () => { const d = draftFromState(state); setDraft(d); setSaved(d); setBase({ version: state.version, contextFingerprint: state.contextFingerprint }); };
    if (initFor.current !== fileId) { initFor.current = fileId; resync(); return; }
    if (busyRef.current) return;
    if (!dirtyRef.current) { resync(); return; }
    // Dirty: never overwrite edits. Context-only changes (e.g. own policy adoption) are safe while the input version is unchanged.
    setBase((b) => (b && b.version === state.version && b.contextFingerprint !== state.contextFingerprint ? { ...b, contextFingerprint: state.contextFingerprint } : b));
  }, [state, fileId]);

  const inputs = useMemo(() => Object.values(draft.rows), [draft.rows]);
  const result = useMemo(() => (state ? buildReconciliation(state.loans, state.fiscalYearEnd, inputs, state.priorYear) : null), [state, inputs]);
  const dirty = canonical(draft) !== canonical(saved);
  dirtyRef.current = dirty;
  const conflict = !!state && !!base && state.version !== base.version;
  const reloadLatest = () => { if (!state) return; const d = draftFromState(state); setDraft(d); setSaved(d); setBase({ version: state.version, contextFingerprint: state.contextFingerprint }); };

  const inputFor = (key: string) => {
    const row = result?.rows.find((r) => r.key === key);
    return draft.rows[key] ?? (row ? defaultReconciliationInput(row) : null);
  };
  const update = (key: string, patch: Partial<ReconciliationRowInput>) => {
    if (locked) return;
    const cur = inputFor(key);
    if (!cur) return;
    setDraft((d) => ({ ...d, rows: { ...d.rows, [key]: { ...cur, ...patch } } }));
  };

  const applyState = (s: ReconciliationState) => {
    queryClient.setQueryData(getGetReconciliationQueryKey(fileId), s);
    const d = draftFromState(s);
    setDraft(d);
    setSaved(d);
    setBase({ version: s.version, contextFingerprint: s.contextFingerprint });
  };

  const payload = (d: Draft) => ({ version: base!.version, contextFingerprint: base!.contextFingerprint, rows: Object.values(d.rows), scopeExplanation: d.scopeExplanation });

  const onSave = () => {
    if (!state || !base || conflict || isError || isFetching) return;
    save.mutate({ id: fileId, data: payload(draft) }, {
      onSuccess: (s) => { applyState(s); toast({ title: "Reconciliation saved", description: `Version ${s.version}.` }); },
      onError: (err) => toast({ title: "Save failed - your edits are kept", description: getErrorMessage(err), variant: "destructive" }),
    });
  };
  const onConfirm = () => {
    if (!state || !base || dirty || conflict || isError || isFetching) return;
    confirm.mutate({ id: fileId, data: payload(saved) }, {
      onSuccess: (s) => { applyState(s); toast({ title: "Reconciliation confirmed", description: "Recorded in the immutable review history." }); },
      onError: (err) => toast({ title: "Confirmation failed", description: getErrorMessage(err), variant: "destructive" }),
    });
  };

  const onPolicyAdopted = () => {
    // Fetch the complete context, not a patched loan with an old fingerprint
    // and review status. The sync effect keeps unsaved lead-sheet inputs.
    refetch();
  };

  if (isLoading) return <Skeleton />;
  if (!state || !result || !base) {
    return (
      <div className="mx-auto flex min-h-[60dvh] max-w-lg flex-col items-center justify-center gap-3 p-6 text-center" role="alert">
        <AlertTriangle className="h-8 w-8 text-destructive" aria-hidden="true" />
        <h1 className="text-lg font-semibold">Reconciliation could not be loaded</h1>
        <p className="text-sm text-muted-foreground">{getErrorMessage(error)}</p>
        <div className="flex gap-2">
          <Button onClick={() => refetch()} className="gap-1.5" data-testid="button-retry"><RefreshCw className="h-4 w-4" aria-hidden="true" />Retry</Button>
          <Link href={`/client/${clientId}/file/${fileId}`} className="inline-flex h-10 items-center rounded-md border px-4 text-sm">Back to file</Link>
        </div>
      </div>
    );
  }

  const savedUnresolved = result.rows.filter((r) => {
    const s = saved.rows[r.key];
    return (s?.treatment ?? "unresolved") === "unresolved" && (s?.amount ?? null) !== null;
  });
  const issueRows = result.rows.filter((r) => r.issue);
  const groups = Array.from(new Set(result.rows.map((r) => r.group)));
  // Only agreements of this file; external predecessors from the endpoint are read-only population.
  const assetLoans = state.loans.filter((l) => l.fileId === fileId && (l.isCapitalLease || l.collateralType || (l.assetPolicyAdoptions?.length ?? 0) > 0)).map(l => withAssetComparative(l, state.priorYear));
  const rowKeys = new Set(result.rows.map((r) => r.key));
  const orphans = Object.values(draft.rows).filter((i) => !rowKeys.has(i.key));
  const peers = result.rows.map((r) => { const i = inputFor(r.key)!; return { row: r, input: i, diff: i.amount === null || r.amount === null ? null : Math.round((r.amount - i.amount) * 100) / 100 }; });
  const lastConfirmation = [...state.confirmations].sort((a, b) => b.version - a.version)[0];
  const confirmBlock = !canWrite ? "Read-only access." : conflict ? "A newer saved version exists. Reload it before saving or confirming." : dirty ? "Save your changes before confirming; only saved input can be confirmed." : savedUnresolved.length > 0 ? `${savedUnresolved.length} row(s) have an engagement amount but treatment is still Unresolved. Confirm records them as unresolved.` : null;

  const statusBadge = {
    unreviewed: { icon: CircleDashed, cls: "border-slate-300 bg-slate-100 text-slate-800", text: "Not yet confirmed" },
    current: { icon: ShieldCheck, cls: "border-emerald-300 bg-emerald-50 text-emerald-900", text: "Confirmed review is current" },
    stale: { icon: AlertTriangle, cls: "border-amber-400 bg-amber-50 text-amber-900", text: "STALE: inputs or agreements changed since last confirmation" },
  }[state.reviewStatus];
  const StatusIcon = statusBadge.icon;

  return (
    <div className="min-h-[100dvh] bg-background">
      <PageHeader
        backHref={`/client/${clientId}/file/${fileId}`}
        breadcrumb={<>
          <Link href="/" className="font-semibold hover:text-foreground">Clients</Link><span className="text-border">/</span>
          <Link href={`/client/${clientId}`} className="hover:text-foreground">Year-End Files</Link><span className="text-border">/</span>
          <Link href={`/client/${clientId}/file/${fileId}`} className="hover:text-foreground">Year-End File</Link>
        </>}
        title={state.clientName}
        subtitle={`Lead sheet reconciliation | Year end ${state.fiscalYearEnd}`}
        actionLayout="toolbar"
        actions={<div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={isFetching || busy} onClick={() => refetch()} className="gap-1.5"><RefreshCw className="h-4 w-4" aria-hidden="true" />{isFetching ? "Refreshing..." : "Refresh calculations"}</Button>
          <Button variant="outline" size="sm" disabled={dirty || busy || conflict} onClick={() => exportReconciliationXlsx(state).catch(err => toast({ title: "Excel export failed", description: getErrorMessage(err), variant: "destructive" }))}>Reconciliation Excel</Button>
          <Button variant="outline" size="sm" disabled={dirty || busy || conflict} onClick={() => { try { exportReconciliationPdf(state); } catch (err) { toast({ title: "PDF export failed", description: getErrorMessage(err), variant: "destructive" }); } }}>Reconciliation PDF</Button>
          {canWrite && <>
            <Button size="sm" variant="outline" className="gap-1.5" disabled={!dirty || busy || conflict || isError || isFetching} onClick={onSave} data-testid="button-save-reconciliation"><Save className="h-4 w-4" aria-hidden="true" />{save.isPending ? "Saving..." : dirty ? "Save changes" : "Saved"}</Button>
            <Button size="sm" className="gap-1.5" disabled={dirty || busy || conflict || isError || isFetching} onClick={onConfirm} data-testid="button-confirm-reconciliation" aria-describedby="confirm-note"><CheckCircle2 className="h-4 w-4" aria-hidden="true" />{confirm.isPending ? "Confirming..." : "Confirm review"}</Button>
          </>}
        </div>}
      />

      <main className="mx-auto max-w-[1600px] space-y-4 px-4 py-4 md:px-6">
        {isError && <p role="alert" className="rounded-md border border-destructive/50 p-3 text-sm text-destructive">Calculations could not be refreshed. Your inputs are kept. Refresh before saving or confirming: {getErrorMessage(error)}</p>}
        <div className={`flex flex-wrap items-center gap-3 rounded-md border px-3 py-2 text-sm ${statusBadge.cls}`} role="status" data-testid="status-review">
          <StatusIcon className="h-4 w-4" aria-hidden="true" />
          <strong>{statusBadge.text}</strong>
          {lastConfirmation && <span className="text-xs">Last confirmed v{lastConfirmation.version} by {lastConfirmation.confirmedBy}, {new Date(lastConfirmation.confirmedAt).toLocaleString()}</span>}
          {dirty && <span className="ml-auto rounded bg-background/70 px-2 py-0.5 text-xs font-semibold">Unsaved changes</span>}
          {!canWrite && <span className="ml-auto text-xs">Read-only</span>}
        </div>
        {conflict && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-version-conflict">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            <span>Someone saved version {state.version} while you were editing version {base.version}. Your edits are kept but cannot be saved. Copy anything you need, then reload.</span>
            <Button size="sm" variant="outline" className="ml-auto" onClick={reloadLatest} data-testid="button-reload-latest">Discard my edits and reload v{state.version}</Button>
          </div>
        )}
        {busy && <p className="text-xs text-muted-foreground" role="status">Request in progress; editing is paused until it completes.</p>}
        <details className="rounded-md border bg-card px-3 py-2 text-xs" data-testid="help-reconciliation">
          <summary className="cursor-pointer font-medium">How this reconciliation works</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>Enter each engagement lead sheet balance signed: debits positive, credits negative. Leave blank if the line is not in the engagement file; blank is not zero.</li>
            <li>Difference = application minus engagement. Map account number, name and source reference for every line with a difference.</li>
            <li>Choose a treatment. Entries are proposed only when lines in the same group and treatment are fully mapped, use supported metrics and net to zero.</li>
            <li>Already recorded and Scope difference never create entries; explain them in the row or the scope explanation.</li>
            <li>Save, then Confirm. Any later change to agreements or inputs marks the confirmed review stale.</li>
          </ol>
        </details>
        {confirmBlock && <p id="confirm-note" className="text-xs text-muted-foreground">{confirmBlock}</p>}

        {(result.warnings.length > 0 || issueRows.length > 0) && (
          <section aria-label="Calculation warnings" className="rounded-md border border-amber-300 bg-amber-50/60 p-3 text-xs text-amber-900">
            <ul className="space-y-0.5">{result.warnings.map((w) => <li key={w} className="flex gap-1.5"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{w}</li>)}
              {issueRows.map((r) => <li key={r.key} className="flex gap-1.5"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{r.label}: {r.issue}</li>)}</ul>
          </section>
        )}

        <p className="text-xs text-muted-foreground md:hidden">Scroll the table sideways to see all balances and treatments. Expand a line for its source and explanation.</p>
        <div className="overflow-x-auto rounded-md border bg-card" role="region" aria-label="Reconciliation balances, scroll horizontally on narrow screens" tabIndex={0}>
          <table className="w-full min-w-[1200px] text-xs" data-testid="table-reconciliation">
            <caption className="sr-only">Lead sheet reconciliation. Debits positive, credits negative. Difference equals application minus engagement.</caption>
            <thead className="sticky top-0 bg-muted/80 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="w-6" />
                <th scope="col" className="sticky left-0 z-10 min-w-[15rem] bg-muted px-2 py-2 font-medium">Line / support</th>
                <th scope="col" className="px-2 py-2 font-medium">Account</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">Engagement (Dr+/Cr-)</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">Application</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">Difference</th>
                <th scope="col" className="px-2 py-2 font-medium">Treatment</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g}>
                  <tr className="bg-muted/40"><th colSpan={7} scope="colgroup" className="px-2 py-1.5 text-left text-xs font-semibold">{reconciliationKeyLabel(g)}</th></tr>
                  {result.rows.filter((r) => r.group === g).map((r) => {
                    const inp = inputFor(r.key)!;
                    const diff = inp.amount === null || r.amount === null ? null : Math.round((r.amount - inp.amount) * 100) / 100;
                    const open = expanded === r.key;
                    const edited = draft.rows[r.key] !== undefined && JSON.stringify(draft.rows[r.key]) !== JSON.stringify(saved.rows[r.key]);
                    const id = r.key.replace(/[^a-zA-Z0-9_-]/g, "_");
                    return (
                      <Fragment key={r.key}>
                        <tr className={`border-t align-top ${edited ? "bg-amber-50/50 dark:bg-amber-950/20" : ""}`} data-testid={`row-recon-${id}`}>
                          <td className="py-1.5 pl-1">
                            <button aria-expanded={open} aria-controls={`detail-${id}`} aria-label={`${open ? "Hide" : "Show"} detail for ${r.label}`} onClick={() => setExpanded(open ? null : r.key)} className="rounded p-0.5 hover:bg-muted">
                              {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                            </button>
                          </td>
                          <td className="sticky left-0 z-10 min-w-[15rem] max-w-[20rem] bg-card px-2 py-1.5">
                            <div className="font-medium">{r.label}</div>
                            <div className="text-[11px] text-muted-foreground">{r.population} — {r.lender}</div>
                            <div className="mt-0.5 flex flex-wrap gap-x-2">{r.support.map((s) => <Link key={s.id} href={`/client/${clientId}/file/${fileId}/loan/${s.id}`} className="inline-flex items-center gap-0.5 text-[11px] text-primary underline-offset-2 hover:underline" data-testid={`link-support-${s.id}`}>{s.name}<ExternalLink className="h-2.5 w-2.5" aria-hidden="true" /></Link>)}</div>
                            {r.issue && <div className="mt-0.5 text-[11px] text-amber-700">{r.issue}</div>}
                          </td>
                          <td className="px-2 py-1.5">
                            <div className="flex min-w-[12rem] flex-col gap-1">
                              <Input aria-label={`Account number for ${r.label}`} className="h-7 w-20 font-mono text-xs" disabled={locked} value={inp.accountNumber} maxLength={100} onChange={(e) => update(r.key, { accountNumber: e.target.value })} data-testid={`input-account-number-${id}`} />
                              <Input aria-label={`Account name for ${r.label}`} className="h-7 min-w-[10rem] text-xs" disabled={locked} value={inp.accountName} maxLength={200} onChange={(e) => update(r.key, { accountName: e.target.value })} data-testid={`input-account-name-${id}`} />
                            </div>
                          </td>
                          <td className="px-2 py-1.5 text-right">
                            <Input aria-label={`Engagement amount for ${r.label}, debit positive credit negative; leave blank if not entered`} type="number" step="0.01" placeholder="blank" className="ml-auto h-7 w-32 text-right font-mono text-xs" disabled={locked}
                              value={inp.amount === null ? "" : String(inp.amount)}
                              onChange={(e) => { const v = e.target.value; const n = Number(v); update(r.key, { amount: v.trim() === "" || !Number.isFinite(n) ? null : n }); }} data-testid={`input-amount-${id}`} />
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono" data-testid={`text-app-amount-${id}`}>{signed(r.amount)}</td>
                          <td className={`px-2 py-1.5 text-right font-mono ${diff !== null && diff !== 0 ? "font-semibold" : ""}`} data-testid={`text-diff-${id}`}>{diff === null ? <span className="italic text-muted-foreground">n/a</span> : signed(diff)}
                            {diff !== null && (() => { const why = noEntryReason(r, inp, diff, result.entries, peers); return why ? <div className="mt-0.5 max-w-[14rem] whitespace-normal text-left font-sans text-[10px] font-normal text-amber-700" data-testid={`text-no-entry-${id}`}>{why}</div> : null; })()}</td>
                          <td className="px-2 py-1.5">
                            <select aria-label={`Treatment for ${r.label}`} disabled={locked} value={inp.treatment} onChange={(e) => update(r.key, { treatment: e.target.value as ReconciliationRowInputTreatment })} className="h-8 w-full min-w-[13rem] rounded-md border border-input bg-background px-1 text-xs" data-testid={`select-treatment-${id}`}>
                              {Object.entries(TREATMENTS).map(([v, l]) => <option key={v} value={v}>{l}{v === r.suggestedTreatment ? " (suggested)" : ""}</option>)}
                            </select>
                          </td>
                        </tr>
                        {open && (
                          <tr id={`detail-${id}`} className="bg-muted/20">
                            <td />
                            <td colSpan={6} className="px-2 py-2">
                              <div className="grid gap-2 md:grid-cols-2">
                                <div className="space-y-1"><Label htmlFor={`src-${id}`} className="text-[11px]">Source reference</Label><Input id={`src-${id}`} className="h-7 text-xs" disabled={locked} maxLength={1000} value={inp.sourceReference} onChange={(e) => update(r.key, { sourceReference: e.target.value })} data-testid={`input-source-${id}`} /></div>
                                <div className="space-y-1"><Label htmlFor={`exp-${id}`} className="text-[11px]">Explanation</Label><Textarea id={`exp-${id}`} rows={2} className="text-xs" disabled={locked} maxLength={3000} value={inp.explanation} onChange={(e) => update(r.key, { explanation: e.target.value })} data-testid={`input-explanation-${id}`} /></div>
                              </div>
                              <p className="mt-1 text-[11px] text-muted-foreground">Suggested treatment: {TREATMENTS[r.suggestedTreatment]}. You choose the final treatment.</p>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </Fragment>
              ))}
              {result.rows.length === 0 && <tr><td colSpan={7} className="p-8 text-center text-sm text-muted-foreground">No supported lead sheet lines for this file. Add agreements on the file page to build a reconciliation population.</td></tr>}
            </tbody>
          </table>
        </div>

        {orphans.length > 0 && (
          <section aria-labelledby="orphan-h" className="rounded-md border border-amber-300 bg-card p-3">
            <h2 id="orphan-h" className="text-sm font-semibold">Saved inputs no longer in the supported population ({orphans.length})</h2>
            <p className="mb-2 text-xs text-muted-foreground">The lender or population for these saved lines changed. They are retained, not deleted. Explain each, or clear its amount to mark it inapplicable.</p>
            <ul className="divide-y">{orphans.map((o) => { const oid = o.key.replace(/[^a-zA-Z0-9_-]/g, "_"); return (
              <li key={o.key} className="grid gap-2 py-2 text-xs md:grid-cols-[1fr_8rem_1fr_1.5fr_auto]" data-testid={`row-orphan-${oid}`}>
                <div><div className="font-mono">{o.accountNumber || "(no account)"} {o.accountName}</div><div className="text-[10px] text-muted-foreground">{reconciliationKeyLabel(o.key)}</div><div>Amount: {signed(o.amount)} | {TREATMENTS[o.treatment]}</div></div>
                <select aria-label={`Treatment for orphan ${o.accountName || o.key}`} disabled={locked} value={o.treatment} onChange={(e) => update(o.key, { treatment: e.target.value as ReconciliationRowInputTreatment })} className="h-7 rounded-md border border-input bg-background px-1 text-xs">{Object.entries(TREATMENTS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                <Input aria-label={`Source reference for orphan ${o.accountName || o.key}`} className="h-7 text-xs" disabled={locked} maxLength={1000} value={o.sourceReference} onChange={(e) => update(o.key, { sourceReference: e.target.value })} />
                <Textarea aria-label={`Explanation for orphan ${o.accountName || o.key}`} rows={1} className="text-xs" disabled={locked} maxLength={3000} value={o.explanation} onChange={(e) => update(o.key, { explanation: e.target.value })} />
                <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={locked || o.amount === null} onClick={() => update(o.key, { amount: null })} data-testid={`button-clear-orphan-amount-${oid}`}>Clear amount</Button>
              </li>); })}</ul>
          </section>
        )}

        <section aria-labelledby="scope-h" className="rounded-md border bg-card p-3">
          <Label id="scope-h" htmlFor="scope" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Scope explanation</Label>
          <Textarea id="scope" rows={3} className="mt-1 text-sm" disabled={locked} maxLength={4000} value={draft.scopeExplanation} onChange={(e) => { if (!locked) setDraft((d) => ({ ...d, scopeExplanation: e.target.value })); }} placeholder="Explain population differences, e.g. balances outside the application or predecessor agreements." data-testid="input-scope-explanation" />
        </section>

        <section aria-labelledby="entries-h" className="rounded-md border bg-card p-3">
          <h2 id="entries-h" className="mb-2 text-sm font-semibold">Proposed entries</h2>
          {result.entries.length === 0 ? <p className="text-xs text-muted-foreground">No entries proposed from current inputs.</p> : (
            <div className="grid gap-3 lg:grid-cols-2">{result.entries.map((e) => (
              <div key={e.id} className="rounded border p-2 text-xs" data-testid={`entry-${e.id}`}>
                <div className="mb-1 font-medium">{e.memo}</div>
                <table className="w-full font-mono"><caption className="sr-only">{e.memo}</caption>
                  <thead><tr className="text-left text-muted-foreground"><th className="font-medium">Account</th><th className="text-right font-medium">Debit</th><th className="text-right font-medium">Credit</th></tr></thead>
                  <tbody>{e.lines.map((l) => <tr key={l.key}><td className={l.credit ? "pl-4" : ""}>{l.account}</td><td className="text-right">{l.debit ? formatCurrency(l.debit) : ""}</td><td className="text-right">{l.credit ? formatCurrency(l.credit) : ""}</td></tr>)}</tbody>
                </table>
                {e.assumptions.length > 0 && <ul className="mt-1 list-disc pl-4 text-[11px] text-muted-foreground">{e.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>}
              </div>))}</div>
          )}
        </section>

        <section aria-labelledby="assets-h" className="rounded-md border bg-card p-3">
          <h2 id="assets-h" className="mb-2 text-sm font-semibold">Asset depreciation policy by agreement</h2>
          {assetLoans.length === 0 ? <p className="text-xs text-muted-foreground">No agreements in this population carry an asset.</p> : (
            <ul className="divide-y">{assetLoans.map((l) => (
              <li key={l.id} className="py-2">
                <button className="flex w-full items-center gap-2 text-left text-sm" aria-expanded={policyLoan === l.id} onClick={() => setPolicyLoan(policyLoan === l.id ? null : l.id)} data-testid={`button-policy-${l.id}`}>
                  {policyLoan === l.id ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                  <span className="font-medium">{l.name}</span>
                  <span className="text-xs text-muted-foreground">{l.isCapitalLease ? "Capital lease" : "Collateral"}{l.assetDescription || l.collateralDescription ? ` | ${l.assetDescription || l.collateralDescription}` : ""} | {(l.assetPolicyAdoptions?.length ?? 0)} adoption(s)</span>
                </button>
                {policyLoan === l.id && <div className="mt-2 pl-6"><DepreciationPolicyEditor loan={l} clientId={clientId} yearEnd={state.fiscalYearEnd} canWrite={canWrite} onAdopted={onPolicyAdopted} /></div>}
              </li>))}</ul>
          )}
        </section>

        <section aria-labelledby="hist-h" className="rounded-md border bg-card p-3">
          <h2 id="hist-h" className="mb-2 text-sm font-semibold">Confirmation history (immutable)</h2>
          {state.confirmations.length === 0 ? <p className="text-xs text-muted-foreground">Never confirmed.</p> : (
            <ul className="divide-y text-xs">{[...state.confirmations].sort((a, b) => b.version - a.version).map((c) => (
              <li key={`${c.version}-${c.confirmedAt}`} className="flex flex-wrap gap-x-3 py-1.5"><span className="font-mono">v{c.version}</span><span>{c.confirmedBy}</span><span>{new Date(c.confirmedAt).toLocaleString()}</span><span className="text-muted-foreground">{c.rows.length} row input(s) | {c.rows.filter((x) => x.treatment === "unresolved").length} unresolved</span><span className="font-mono text-muted-foreground" title="Context fingerprint">{c.contextFingerprint.slice(0, 10)}</span></li>
            ))}</ul>
          )}
        </section>
      </main>
    </div>
  );
}
