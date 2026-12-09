import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetLeaseChangesQueryKey,
  getGetLoanQueryKey,
  getGetReconciliationQueryKey,
  getListLoansQueryKey,
  useConfirmLeaseChange,
  useGetLeaseChanges,
  useImportLeaseChange,
  usePreviewLeaseChange,
  useSaveLeaseChangeDraft,
  type LeaseChange,
  type LeaseChangeHistory,
  type LeaseChangePreview,
  type Loan,
} from "@workspace/api-client-react";
import { AlertTriangle, FileDown, FilePlus2, FileUp, Pencil, Plus, RefreshCw, Trash2, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { formatCurrency } from "@/lib/format";
import { getErrorMessage } from "@/lib/errors";
import { calculateBookedSchedule, capitalLeaseChangeImpacts } from "@/lib/aspe-utils";

type Kind = "amendment" | "buyout";
type Base = { version: number; revisionId: string };
type FlowRow = { date: string; amount: string; sourceReference: string };
type Form = Omit<LeaseChange, "cashFlows" | "settlementPrincipal" | "settlementInterest" | "fees" | "tax" | "remainingAssetLifeMonths"> & {
  cashFlows: FlowRow[]; settlementPrincipal: string; settlementInterest: string; fees: string; tax: string; remainingAssetLifeMonths: string;
};

const money = (v: unknown) => formatCurrency(Number(v ?? 0));
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = () => ymd(new Date());
const isConflict = (e: unknown) => (e as { status?: number })?.status === 409;

function seedFlows(loan: Loan, effectiveDate: string, sameDay: "replace" | "after"): FlowRow[] {
  let schedule: { date: Date; payment: number; balance: number }[] = [];
  try {
    schedule = calculateBookedSchedule(loan as unknown as Parameters<typeof calculateBookedSchedule>[0]).schedule;
  } catch {
    return [];
  }
  const future = schedule.filter((r) => {
    const d = ymd(new Date(r.date));
    return r.payment > 0 && (sameDay === "replace" ? d >= effectiveDate : d > effectiveDate);
  });
  const rows = future.map((r) => ({ date: ymd(new Date(r.date)), amount: r.payment.toFixed(2), sourceReference: "Original lease schedule (unchanged)" }));
  const last = schedule[schedule.length - 1];
  if (last && last.balance > 0.005 && ymd(last.date) >= effectiveDate) {
    const date = ymd(last.date);
    const tail = rows.find(r => r.date === date);
    if (tail) { tail.amount = (Number(tail.amount) + last.balance).toFixed(2); tail.sourceReference += "; unpaid ending obligation"; }
    else rows.push({ date, amount: last.balance.toFixed(2), sourceReference: "Original unpaid ending obligation, not an assumed purchase" });
  }
  return rows;
}

function toForm(c: LeaseChange): Form {
  return {
    ...c,
    effectiveDate: c.effectiveDate.slice(0, 10),
    cashFlows: c.cashFlows.map((f) => ({ date: f.date.slice(0, 10), amount: String(f.amount), sourceReference: f.sourceReference })),
    settlementPrincipal: String(c.settlementPrincipal ?? 0), settlementInterest: String(c.settlementInterest ?? 0),
    fees: String(c.fees ?? 0), tax: String(c.tax ?? 0), remainingAssetLifeMonths: c.remainingAssetLifeMonths ? String(c.remainingAssetLifeMonths) : "",
  };
}

function blankForm(loan: Loan, kind: Kind): Form {
  const effectiveDate = today();
  return {
    kind, effectiveDate, sameDayPayment: "after", sourceReference: "", rationale: "",
    cashFlows: kind === "amendment" ? seedFlows(loan, effectiveDate, "after") : [],
    settlementPrincipal: "0", settlementInterest: "0", settlementInterestTreatment: "separate", fees: "0", feeTreatment: "expense", tax: "0", taxTreatment: "excluded",
    ownership: kind === "amendment" ? "unchanged" : "owned", remainingAssetLifeMonths: "", issues: [], resolvedIssues: [],
  };
}

function fromForm(f: Form): LeaseChange {
  const buyout = f.kind === "buyout";
  return {
    kind: f.kind, effectiveDate: f.effectiveDate, sameDayPayment: f.sameDayPayment, sourceReference: f.sourceReference.trim(),
    documentId: f.documentId, rationale: f.rationale.trim(),
    otherTerms: f.otherTerms,
    cashFlows: buyout ? [] : f.cashFlows.map((r) => ({ date: r.date, amount: Number(r.amount), sourceReference: r.sourceReference.trim() })),
    settlementPrincipal: buyout ? Number(f.settlementPrincipal || 0) : 0, settlementInterest: buyout ? Number(f.settlementInterest || 0) : 0,
    settlementInterestTreatment: f.settlementInterestTreatment,
    fees: buyout ? Number(f.fees || 0) : 0, feeTreatment: f.feeTreatment, tax: buyout ? Number(f.tax || 0) : 0, taxTreatment: buyout ? f.taxTreatment : "excluded",
    ownership: buyout ? f.ownership : "unchanged",
    ...(f.remainingAssetLifeMonths ? { remainingAssetLifeMonths: Number(f.remainingAssetLifeMonths) } : {}),
    issues: f.issues, resolvedIssues: f.resolvedIssues,
  };
}

function validate(f: Form): string[] {
  const e: string[] = [];
  if (!f.effectiveDate) e.push("Effective date is required.");
  if (!f.sourceReference.trim()) e.push("Source reference is required.");
  if (!f.rationale.trim()) e.push("Rationale is required.");
  if (f.kind === "amendment") {
    if (!f.cashFlows.length) e.push("Enter the complete remaining financing cash flows.");
    f.cashFlows.forEach((r, i) => {
      if (!r.date || r.amount === "" || Number(r.amount) < 0 || !r.sourceReference.trim()) e.push(`Cash flow ${i + 1} needs a date, non-negative amount and source.`);
      else if (r.date < f.effectiveDate) e.push(`Cash flow ${i + 1} is before the effective date.`);
    });
  } else {
    if (!(Number(f.settlementPrincipal) + Number(f.settlementInterest) > 0)) e.push("Enter the actual buyout amounts paid.");
    if (f.taxTreatment === "unresolved") e.push("Resolve the sales tax treatment.");
    if (f.ownership === "owned" && !(Number(f.remainingAssetLifeMonths) >= 1)) e.push("Remaining asset life (months) is required for an owned asset.");
  }
  const open = f.issues.filter((i) => !f.resolvedIssues.includes(i));
  if (open.length) e.push(`${open.length} material issue(s) still need correction and acknowledgment.`);
  return e;
}

export function LeaseChangePanel({ loan, canWrite }: { loan: Loan; canWrite: boolean }) {
  const id = loan.id;
  const qc = useQueryClient();
  const { toast } = useToast();
  const history = useGetLeaseChanges(id, { query: { enabled: !!id, queryKey: getGetLeaseChangesQueryKey(id), staleTime: 0 } });
  const saveDraft = useSaveLeaseChangeDraft();
  const preview = usePreviewLeaseChange();
  const confirm = useConfirmLeaseChange();
  const importDoc = useImportLeaseChange();
  const fileRef = useRef<HTMLInputElement>(null);
  const pendingKind = useRef<Kind>("amendment");

  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [editingChangeId, setEditingChangeId] = useState<string | null>(null);
  const [base, setBase] = useState<Base | null>(null);
  const [editedSinceImport, setEdited] = useState(true);
  const [result, setResult] = useState<LeaseChangePreview | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [level, setLevel] = useState({ date: "", count: "", payment: "" });

  const data = history.data;
  useEffect(() => {
    if (data?.revisionId && data.revisionId !== loan.currentRevisionId) {
      qc.invalidateQueries({ queryKey: getGetLoanQueryKey(id) });
    }
  }, [data?.revisionId, loan.currentRevisionId, id, qc]);
  const confirmedImpacts = useMemo(() => {
    try { return capitalLeaseChangeImpacts({ ...loan, leaseChanges: history.data?.confirmed ?? loan.leaseChanges }); }
    catch { return []; }
  }, [loan, history.data]);
  const errors = useMemo(() => (form ? validate(form) : []), [form]);

  const afterSuccess = (h: LeaseChangeHistory) => {
    qc.setQueryData(getGetLeaseChangesQueryKey(id), h);
    qc.invalidateQueries({ queryKey: getGetLoanQueryKey(id) });
    qc.invalidateQueries({ queryKey: getListLoansQueryKey(loan.fileId) });
    qc.invalidateQueries({ queryKey: getGetReconciliationQueryKey(loan.fileId) });
    qc.invalidateQueries({ queryKey: getGetLeaseChangesQueryKey(id) });
  };
  const fail = (e: unknown, title: string) => {
    if (isConflict(e)) setConflict(true);
    const msg = getErrorMessage(e);
    setError(msg);
    toast({ title, description: msg, variant: "destructive" });
  };

  const start = (f: Form, imported: boolean, replaceId?: string, fromDraft = false) => {
    if (!data) return;
    setBase({ version: data.version, revisionId: data.revisionId });
    setEditingChangeId(replaceId ?? null);
    setForm(f); setEdited(!imported || !f.issues.length); setResult(null); setReviewed(false); setError(null); setConflict(false);
    if (fromDraft && f.revisionId && f.revisionId !== data.revisionId) {
      setConflict(true); setError("The original lease changed after this draft was saved. Reload the latest evidence and review these inputs before proceeding.");
    }
    setLevel({ date: "", count: "", payment: "" });
    setOpen(true);
  };
  const edit = (patch: Partial<Form>) => {
    setForm((f) => (f ? { ...f, ...patch } : f));
    setEdited(true); setResult(null); setReviewed(false);
  };
  const setFlow = (i: number, patch: Partial<FlowRow>) => form && edit({ cashFlows: form.cashFlows.map((r, n) => (n === i ? { ...r, ...patch } : r)) });

  const onUpload = (file: File | undefined) => {
    if (!file) return;
    const kind = pendingKind.current;
    importDoc.mutate({ id, data: { file, kind } }, {
      onSuccess: (c) => start(toForm({ ...c, kind }), true),
      onError: (e) => toast({ title: "Couldn't read the document", description: getErrorMessage(e), variant: "destructive" }),
    });
    if (fileRef.current) fileRef.current.value = "";
  };

  const req = (extra: { previewHash?: string; cancel?: boolean } = {}) => ({
    expectedVersion: base!.version,
    expectedRevisionId: base!.revisionId,
    ...(extra.cancel ? {} : { change: fromForm(form!), ...(editingChangeId ? { replaceChangeId: editingChangeId } : {}) }),
    ...extra,
  });
  const onSave = () => saveDraft.mutate({ id, data: req() }, {
    onSuccess: (h) => { qc.setQueryData(getGetLeaseChangesQueryKey(id), h); setBase({ version: h.version, revisionId: h.revisionId }); setError(null); toast({ title: "Draft saved" }); },
    onError: (e) => fail(e, "Draft was not saved"),
  });
  const onPreview = () => preview.mutate({ id, data: req() }, {
    onSuccess: (p) => { setResult(p); setReviewed(false); setError(null); },
    onError: (e) => fail(e, "Preview failed"),
  });
  const onConfirm = () => result && confirm.mutate({ id, data: req({ previewHash: result.previewHash }) }, {
    onSuccess: (h) => {
      afterSuccess(h);
      setOpen(false);
      setForm(null);
      setEditingChangeId(null);
      toast({
        title: editingChangeId
          ? (form?.kind === "buyout" ? "Buyout updated" : "Amendment updated")
          : (form?.kind === "buyout" ? "Buyout recorded" : "Amendment confirmed"),
      });
    },
    onError: (e) => fail(e, "Not confirmed"),
  });
  const onDiscard = () => data && saveDraft.mutate({ id, data: { expectedVersion: data.version, expectedRevisionId: data.revisionId, cancel: true } }, {
    onSuccess: (h) => { afterSuccess(h); toast({ title: "Draft discarded" }); },
    onError: (e) => toast({ title: "Draft not discarded", description: getErrorMessage(e), variant: "destructive" }),
  });
  const reviewLatest = async () => {
    const r = await history.refetch();
    if (r.data) { setBase({ version: r.data.version, revisionId: r.data.revisionId }); setConflict(false); setError(null); setResult(null); setReviewed(false); }
  };
  const generateLevel = () => {
    if (!form || !level.date || !Number.isInteger(Number(level.count)) || Number(level.count) < 1 || Number(level.count) > 1200) {
      setError("Enter a first payment date and 1–1,200 whole payments."); return;
    }
    const start = new Date(`${level.date}T00:00:00`);
    const kept = form.cashFlows.filter((r) => r.date < level.date);
    const gen = Array.from({ length: Number(level.count) }, (_, i) => {
      const d = new Date(start.getFullYear(), start.getMonth() + i, Math.min(start.getDate(), 28 < start.getDate() ? new Date(start.getFullYear(), start.getMonth() + i + 1, 0).getDate() : start.getDate()));
      return { date: ymd(d), amount: Number(level.payment || 0).toFixed(2), sourceReference: form.sourceReference || "Amendment payment schedule" };
    });
    edit({ cashFlows: [...kept, ...gen] });
  };

  if (history.isLoading) return <Skeleton className="h-32 w-full rounded-lg" data-testid="skeleton-lease-changes" />;
  if (history.isError || !data) return (
    <div className="rounded-lg border border-destructive/40 p-4 text-sm" data-testid="error-lease-changes">
      Lease changes could not be loaded. <Button variant="link" size="sm" onClick={() => history.refetch()} data-testid="button-retry-lease-changes">Retry</Button>
    </div>
  );

  const busy = saveDraft.isPending || preview.isPending || confirm.isPending;
  const total = form?.cashFlows.reduce((s, r) => s + Number(r.amount || 0), 0) ?? 0;
  const scheduleNow = seedFlows(loan, today(), "after");

  const actionMenu = (kind: Kind, label: string, Icon: typeof FilePlus2) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" disabled={!!data.draft || importDoc.isPending} data-testid={`button-${kind}-menu`}><Icon className="mr-1 h-4 w-4" />{label}</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onSelect={() => { pendingKind.current = kind; fileRef.current?.click(); }} data-testid={`menu-${kind}-upload`}><FileUp className="mr-2 h-4 w-4" />Upload PDF</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => start(blankForm(loan, kind), false)} data-testid={`menu-${kind}-manual`}><FilePlus2 className="mr-2 h-4 w-4" />Manual entry</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <div className="space-y-4 rounded-lg border bg-card p-4" data-testid="panel-lease-changes">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold">Amendments and buyouts</h3>
          <p className="text-xs text-muted-foreground">Original terms stay as booked until a change is previewed and confirmed. Remaining original schedule: {scheduleNow.length} payment(s), {money(scheduleNow.reduce((s, r) => s + Number(r.amount), 0))}.</p>
        </div>
        {canWrite && <div className="flex gap-2">{actionMenu("amendment", "Amend Lease", FilePlus2)}{actionMenu("buyout", "Record Buyout", Wand2)}
          <input ref={fileRef} type="file" accept="application/pdf" className="hidden" aria-label="Lease change PDF" onChange={(e) => onUpload(e.target.files?.[0])} data-testid="input-lease-change-file" />
        </div>}
      </div>
      {importDoc.isPending && <Skeleton className="h-10 w-full" data-testid="status-importing" />}
      {canWrite && data.draft && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="banner-lease-change-draft">
          <span><AlertTriangle className="mr-1 inline h-4 w-4" />Saved {data.draft.kind}{data.draft.replaceChangeId ? " edit" : ""} draft effective {data.draft.effectiveDate.slice(0, 10)} is not confirmed.</span>
          <span className="flex gap-2">
            <Button size="sm" onClick={() => start(toForm(data.draft!), false, data.draft!.replaceChangeId, true)} data-testid="button-resume-draft">Resume draft</Button>
            <Button size="sm" variant="outline" onClick={onDiscard} disabled={saveDraft.isPending} data-testid="button-discard-draft">Discard draft</Button>
          </span>
        </div>
      )}
      {data.confirmed.length === 0 ? (
        <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground" data-testid="text-no-lease-changes">No confirmed amendments or buyouts. The lease follows its original terms.</p>
      ) : (
        <div className="space-y-2">
          {data.confirmed.map((c, i) => (
            <div key={c.id ?? i} className="rounded-md border p-3 text-sm" data-testid={`row-lease-change-${c.id ?? i}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <details className="min-w-0 flex-1">
                  <summary className="flex cursor-pointer flex-wrap items-center gap-2">
                    <Badge variant="secondary" className="capitalize">{c.kind}</Badge>
                    <span className="font-medium">Effective {c.effectiveDate.slice(0, 10)}</span>
                    <span className="text-muted-foreground">{c.kind === "buyout" ? money(c.settlementPrincipal + c.settlementInterest) : `${c.cashFlows.length} cash flows, ${money(c.cashFlows.reduce((s, f) => s + f.amount, 0))}`}</span>
                    <span className="ml-auto text-xs text-muted-foreground">{c.confirmedBy} {c.confirmedAt?.slice(0, 10)}</span>
                  </summary>
                  <div className="mt-3 space-y-2">
                    <p><span className="text-muted-foreground">Source:</span> {c.sourceReference} {c.id && c.documentId && <a className="ml-2 inline-flex items-center text-primary underline" href={`/api/loans/${loan.id}/lease-changes/${c.id}/document`} target="_blank" rel="noreferrer" data-testid={`link-lease-change-document-${c.id}`}><FileDown className="mr-1 h-3 w-3" />Document</a>}</p>
                    <p><span className="text-muted-foreground">Rationale:</span> {c.rationale}</p>
                    {(c.otherTerms ?? []).map((t, n) => <p key={n}><strong>{t.term}:</strong> {t.value} <span className="text-muted-foreground">({t.sourceReference})</span></p>)}
                    <p className="text-xs text-muted-foreground">Same-day payment: {c.sameDayPayment === "replace" ? "replaced by change" : "paid before change"}</p>
                    {c.kind === "buyout" ? (
                      <p>Principal {money(c.settlementPrincipal)}, interest {money(c.settlementInterest)}, fees {money(c.fees)} ({c.feeTreatment}), tax {money(c.tax)} ({c.taxTreatment}), asset {c.ownership}{c.remainingAssetLifeMonths ? `, ${c.remainingAssetLifeMonths} months remaining life` : ""}</p>
                    ) : (
                      <div className="max-h-48 overflow-y-auto rounded border text-xs">{c.cashFlows.map((f, n) => <div key={n} className="flex gap-3 border-b px-2 py-1 last:border-0"><span className="w-24">{f.date.slice(0, 10)}</span><span className="w-24 text-right tabular-nums">{money(f.amount)}</span><span className="text-muted-foreground">{f.sourceReference}</span></div>)}</div>
                    )}
                    {!!c.resolvedIssues.length && <p className="text-xs text-muted-foreground">Resolved issues: {c.resolvedIssues.join("; ")}</p>}
                    {confirmedImpacts[i] && <div className="overflow-auto"><p className="my-2 font-medium">Confirmed change journal entries</p><table className="w-full text-xs"><thead><tr><th className="text-left">Account</th><th className="text-right">Debit</th><th className="text-right">Credit</th></tr></thead><tbody>{confirmedImpacts[i].lines.map((line, j) => <tr key={j}><td>{line.account}</td><td className="text-right">{money(line.debit)}</td><td className="text-right">{money(line.credit)}</td></tr>)}</tbody></table></div>}
                  </div>
                </details>
                {canWrite && c.id && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="shrink-0"
                    disabled={!!data.draft || importDoc.isPending}
                    onClick={() => start(toForm(c), false, c.id)}
                    data-testid={`button-edit-lease-change-${c.id}`}
                  >
                    <Pencil className="mr-1 h-3.5 w-3.5" />
                    Edit
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <Dialog open={open} onOpenChange={(o) => { if (!busy) { setOpen(o); if (!o) setEditingChangeId(null); } }}>
        <DialogContent className="max-h-[90dvh] max-w-4xl overflow-y-auto" data-testid="dialog-lease-change">
          {form && <>
            <DialogHeader>
              <DialogTitle>
                {editingChangeId
                  ? (form.kind === "buyout" ? "Edit buyout" : "Edit amendment")
                  : (form.kind === "buyout" ? "Record buyout" : "Amend lease")} — {loan.name}
              </DialogTitle>
              <DialogDescription>
                {editingChangeId
                  ? `Update the evidenced terms, preview the recalculated accounting, then confirm. The existing confirmed ${form.kind} stays as booked until you confirm the reviewed preview.`
                  : "Enter evidenced terms, preview the accounting, then confirm. Nothing is posted until you confirm the reviewed preview."}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-5 text-sm">
              <div className="rounded-md border bg-muted/30 p-3 text-xs" data-testid="text-original-terms">
                <p className="font-medium">Original terms (unchanged unless edited below)</p>
                <p className="text-muted-foreground">Principal {money(loan.principal)} · rate {Number(loan.interestRate)}% · term {loan.termMonths ?? loan.termYears * 12} months · payment {money(loan.monthlyPayment ?? loan.paymentOverride)} · started {loan.startDate.slice(0, 10)}</p>
              </div>
              {form.documentId && <p className="text-xs text-muted-foreground" data-testid="text-imported-source">Prefilled from uploaded document. Source references are shown on each field; review and correct as needed.</p>}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1"><Label htmlFor="lc-date">Effective date</Label><Input id="lc-date" type="date" value={form.effectiveDate} onChange={(e) => edit({ effectiveDate: e.target.value })} data-testid="input-effective-date" /></div>
                <div className="space-y-1"><Label>Payment due on the effective date</Label>
                  <Select value={form.sameDayPayment} onValueChange={(v) => edit({ sameDayPayment: v as Form["sameDayPayment"] })}>
                    <SelectTrigger aria-label="Payment due on the effective date" data-testid="select-same-day"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="after">Paid under original terms, change applies after it</SelectItem><SelectItem value="replace">Replaced by the change (not paid under original terms)</SelectItem></SelectContent>
                  </Select></div>
                <div className="space-y-1"><Label htmlFor="lc-src">Source reference</Label><Input id="lc-src" value={form.sourceReference} onChange={(e) => edit({ sourceReference: e.target.value })} placeholder="Agreement, clause, page" data-testid="input-source-reference" /></div>
                <div className="space-y-1 sm:col-span-2"><Label htmlFor="lc-rat">Rationale</Label><Textarea id="lc-rat" value={form.rationale} onChange={(e) => edit({ rationale: e.target.value })} placeholder="Why this is an amendment or buyout and what changed" data-testid="input-rationale" /></div>
              </div>

              {form.kind === "amendment" ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div><p className="font-medium">Complete remaining financing cash flows</p><p className="text-xs text-muted-foreground">Exclude sales tax and service components. Include any terminal obligation (residual, purchase option) on its date.</p></div>
                    <Button type="button" variant="outline" size="sm" onClick={() => {
                      const idx = editingChangeId ? data.confirmed.findIndex((c) => c.id === editingChangeId) : -1;
                      const priorLoan = idx >= 0 ? { ...loan, leaseChanges: data.confirmed.slice(0, idx) } : loan;
                      edit({ cashFlows: seedFlows(priorLoan, form.effectiveDate, form.sameDayPayment) });
                    }} data-testid="button-reload-original"><RefreshCw className="mr-1 h-4 w-4" />Reset to original schedule</Button>
                  </div>
                  <div className="grid items-end gap-2 rounded-md border p-3 sm:grid-cols-4">
                    <div className="space-y-1"><Label htmlFor="lv-date">First changed payment</Label><Input id="lv-date" type="date" value={level.date} onChange={(e) => setLevel({ ...level, date: e.target.value })} data-testid="input-level-date" /></div>
                    <div className="space-y-1"><Label htmlFor="lv-count">Monthly payments</Label><Input id="lv-count" type="number" min="1" value={level.count} onChange={(e) => setLevel({ ...level, count: e.target.value })} data-testid="input-level-count" /></div>
                    <div className="space-y-1"><Label htmlFor="lv-pay">Payment</Label><Input id="lv-pay" type="number" min="0" step="0.01" value={level.payment} onChange={(e) => setLevel({ ...level, payment: e.target.value })} data-testid="input-level-payment" /></div>
                    <Button type="button" variant="secondary" onClick={generateLevel} disabled={!level.date || !(Number(level.count) > 0)} data-testid="button-generate-level">Replace from that date</Button>
                  </div>
                  <div className="max-h-72 space-y-1 overflow-y-auto rounded-md border p-2">
                    {form.cashFlows.map((r, i) => (
                      <div key={i} className="grid grid-cols-[8.5rem_7rem_1fr_auto] gap-2">
                        <Input type="date" aria-label={`Cash flow ${i + 1} date`} value={r.date} onChange={(e) => setFlow(i, { date: e.target.value })} data-testid={`input-flow-date-${i}`} />
                        <Input type="number" min="0" step="0.01" aria-label={`Cash flow ${i + 1} amount`} value={r.amount} onChange={(e) => setFlow(i, { amount: e.target.value })} data-testid={`input-flow-amount-${i}`} />
                        <Input aria-label={`Cash flow ${i + 1} source`} value={r.sourceReference} onChange={(e) => setFlow(i, { sourceReference: e.target.value })} data-testid={`input-flow-source-${i}`} />
                        <Button type="button" variant="ghost" size="icon" aria-label={`Remove cash flow ${i + 1}`} onClick={() => edit({ cashFlows: form.cashFlows.filter((_, n) => n !== i) })} data-testid={`button-remove-flow-${i}`}><Trash2 className="h-4 w-4" /></Button>
                      </div>
                    ))}
                    {!form.cashFlows.length && <p className="p-2 text-xs text-muted-foreground">No cash flows yet.</p>}
                  </div>
                  <div className="flex items-center justify-between">
                    <Button type="button" variant="outline" size="sm" onClick={() => { const last = form.cashFlows[form.cashFlows.length - 1]; edit({ cashFlows: [...form.cashFlows, { date: last?.date ?? form.effectiveDate, amount: last?.amount ?? "", sourceReference: form.sourceReference }] }); }} data-testid="button-add-flow"><Plus className="mr-1 h-4 w-4" />Add cash flow / extend</Button>
                    <span className="text-xs tabular-nums text-muted-foreground" data-testid="text-flow-total">{form.cashFlows.length} flows · {money(total)}</span>
                  </div>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <p className="text-xs text-muted-foreground sm:col-span-2">Enter amounts actually paid, not the original ending option.</p>
                  <div className="space-y-1"><Label htmlFor="b-p">Principal settled</Label><Input id="b-p" type="number" min="0" step="0.01" value={form.settlementPrincipal} onChange={(e) => edit({ settlementPrincipal: e.target.value })} data-testid="input-settlement-principal" /></div>
                  <div className="space-y-1"><Label htmlFor="b-i">Interest settled separately</Label><Input id="b-i" type="number" min="0" step="0.01" value={form.settlementInterest} onChange={(e) => edit({ settlementInterest: e.target.value })} data-testid="input-settlement-interest" /></div>
                  <div className="space-y-1 sm:col-span-2"><Label>Accrued interest allocation</Label><Select value={form.settlementInterestTreatment ?? ""} onValueChange={v => edit({ settlementInterestTreatment: v as Form["settlementInterestTreatment"] })}><SelectTrigger aria-label="Accrued interest allocation"><SelectValue placeholder="Review settlement interest allocation" /></SelectTrigger><SelectContent><SelectItem value="separate">Paid separately as interest</SelectItem><SelectItem value="included_in_principal">Capitalized into the settlement principal</SelectItem></SelectContent></Select><p className="text-xs text-muted-foreground">For a required ending balance with accrued financing included, choose capitalized and do not enter that interest again. Otherwise enter the actual interest paid separately.</p></div>
                  <div className="space-y-1"><Label htmlFor="b-f">Fees</Label><Input id="b-f" type="number" min="0" step="0.01" value={form.fees} onChange={(e) => edit({ fees: e.target.value })} data-testid="input-fees" /></div>
                  <div className="space-y-1"><Label>Fee treatment</Label><Select value={form.feeTreatment} onValueChange={(v) => edit({ feeTreatment: v as Form["feeTreatment"] })}><SelectTrigger data-testid="select-fee-treatment"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="expense">Expense</SelectItem><SelectItem value="asset">Capitalize to asset</SelectItem></SelectContent></Select></div>
                  <div className="space-y-1"><Label htmlFor="b-t">Sales tax</Label><Input id="b-t" type="number" min="0" step="0.01" value={form.tax} onChange={(e) => edit({ tax: e.target.value })} data-testid="input-tax" /></div>
                  <div className="space-y-1"><Label>Tax treatment</Label><Select value={form.taxTreatment} onValueChange={(v) => edit({ taxTreatment: v as Form["taxTreatment"] })}><SelectTrigger data-testid="select-tax-treatment"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="recoverable">Recoverable</SelectItem><SelectItem value="nonrecoverable">Non-recoverable (to asset)</SelectItem><SelectItem value="excluded">Excluded / none</SelectItem><SelectItem value="unresolved">Unresolved</SelectItem></SelectContent></Select></div>
                  <div className="space-y-1"><Label>Asset after buyout</Label><Select value={form.ownership} onValueChange={(v) => edit({ ownership: v as Form["ownership"] })}><SelectTrigger data-testid="select-ownership"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="owned">Owned</SelectItem><SelectItem value="returned">Returned</SelectItem></SelectContent></Select></div>
                  {form.ownership === "owned" && <div className="space-y-1"><Label htmlFor="b-l">Remaining asset life (months)</Label><Input id="b-l" type="number" min="1" max="1200" value={form.remainingAssetLifeMonths} onChange={(e) => edit({ remainingAssetLifeMonths: e.target.value })} data-testid="input-remaining-life" /></div>}
                </div>
              )}

              <details className="rounded border p-3"><summary className="cursor-pointer font-medium">Other changed contractual terms</summary><p className="my-2 text-xs text-muted-foreground">Unchanged original terms carry forward. Record other revised clauses and sources; include financial effects in the payment stream or remaining asset life.</p>{(form.otherTerms ?? []).map((t, i) => <div key={i} className="my-2 grid gap-2 sm:grid-cols-3"><Input aria-label={`Other term ${i + 1}`} placeholder="Term or clause" value={t.term} onChange={e => edit({ otherTerms: form.otherTerms!.map((v, n) => n === i ? { ...v, term: e.target.value } : v) })} /><Input aria-label={`Other term ${i + 1} new value`} placeholder="New terms" value={t.value} onChange={e => edit({ otherTerms: form.otherTerms!.map((v, n) => n === i ? { ...v, value: e.target.value } : v) })} /><Input aria-label={`Other term ${i + 1} source`} placeholder="Source reference" value={t.sourceReference} onChange={e => edit({ otherTerms: form.otherTerms!.map((v, n) => n === i ? { ...v, sourceReference: e.target.value } : v) })} /><Button variant="ghost" size="sm" onClick={() => edit({ otherTerms: form.otherTerms!.filter((_, n) => n !== i) })}>Remove term {i + 1}</Button></div>)}<Button type="button" variant="outline" size="sm" onClick={() => edit({ otherTerms: [...form.otherTerms ?? [], { term: "", value: "", sourceReference: "" }] })}>Add changed term</Button></details>
              {form.kind === "amendment" && <div className="space-y-1"><Label htmlFor="a-life">Revised remaining asset life in months</Label><Input id="a-life" type="number" min="1" max="1200" value={form.remainingAssetLifeMonths} onChange={e => edit({ remainingAssetLifeMonths: e.target.value })} /><p className="text-xs text-muted-foreground">Optional supported reassessment. Otherwise uses the remaining lease term, or remaining economic life where ownership/BPO applies.</p></div>}
              {!!form.issues.length && (
                <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900" data-testid="panel-material-issues">
                  <p className="font-medium"><AlertTriangle className="mr-1 inline h-4 w-4" />Material issues from extraction</p>
                  {!editedSinceImport && <p className="text-xs">Correct the affected fields first; acknowledgment unlocks after an edit.</p>}
                  {form.issues.map((issue, i) => (
                    <label key={i} className="flex items-start gap-2 text-xs">
                      <Checkbox disabled={!editedSinceImport} checked={form.resolvedIssues.includes(issue)} onCheckedChange={(c) => edit({ resolvedIssues: c ? [...form.resolvedIssues, issue] : form.resolvedIssues.filter((r) => r !== issue) })} data-testid={`checkbox-issue-${i}`} />
                      <span>{issue} — I corrected this and confirm the entry reflects the source.</span>
                    </label>
                  ))}
                </div>
              )}

              {!!errors.length && <ul className="list-disc space-y-0.5 pl-5 text-xs text-destructive" data-testid="list-validation">{errors.map((e) => <li key={e}>{e}</li>)}</ul>}
              {error && (
                <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive" role="alert" data-testid="text-lease-change-error">
                  {error} Your entries are preserved.
                  {conflict && <Button size="sm" variant="outline" className="ml-2" onClick={reviewLatest} data-testid="button-review-latest">Reload latest and review (keeps my edits)</Button>}
                </div>
              )}

              {result && (
                <div className="space-y-3 rounded-md border p-3" data-testid="panel-lease-change-preview">
                  <div className="grid gap-2 text-xs sm:grid-cols-3">
                    {([["Liability", result.liabilityBefore, result.liabilityAfter], ["Asset", result.assetBefore, result.assetAfter]] as const).map(([l, b, a]) => <div key={l} className="rounded bg-muted/40 p-2"><p className="text-muted-foreground">{l}</p><p className="tabular-nums">{money(b)} → <strong>{money(a)}</strong></p></div>)}
                    <div className="rounded bg-muted/40 p-2"><p className="text-muted-foreground">Maturity</p><p>{result.beforeMaturity.slice(0, 10)} → <strong>{result.afterMaturity.slice(0, 10)}</strong></p></div>
                    <p>Asset adjustment {money(result.assetAdjustment)}</p><p>Accrued interest {money(result.accruedInterest)}</p><p>Cash {money(result.cash)} · Gain/(loss) {money(result.gainLoss)}</p>
                  </div>
                  <p className="text-sm" data-testid="text-proposed-treatment">{result.proposedTreatment}</p>
                  <table className="w-full text-xs"><thead><tr className="border-b text-left"><th className="py-1">Account</th><th className="text-right">Debit</th><th className="text-right">Credit</th></tr></thead>
                    <tbody>{result.lines.map((l, i) => <tr key={i} className="border-b"><td className="py-1">{l.account}</td><td className="text-right tabular-nums">{l.debit ? money(l.debit) : ""}</td><td className="text-right tabular-nums">{l.credit ? money(l.credit) : ""}</td></tr>)}
                      <tr className="font-medium"><td className="py-1">Total</td><td className="text-right tabular-nums">{money(result.lines.reduce((s, l) => s + l.debit, 0))}</td><td className="text-right tabular-nums">{money(result.lines.reduce((s, l) => s + l.credit, 0))}</td></tr></tbody></table>
                  <label className="flex items-center gap-2"><Checkbox checked={reviewed} onCheckedChange={(c) => setReviewed(!!c)} data-testid="checkbox-reviewed" />I reviewed the source, amounts and journal entries above.</label>
                </div>
              )}
            </div>
            <DialogFooter className="gap-2">
              <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy} data-testid="button-close-lease-change">Close</Button>
              <Button variant="outline" onClick={onSave} disabled={busy || conflict} data-testid="button-save-draft">{saveDraft.isPending ? "Saving..." : "Save draft"}</Button>
              <Button variant="secondary" onClick={onPreview} disabled={busy || conflict || !!errors.length} data-testid="button-preview">{preview.isPending ? "Previewing..." : "Preview"}</Button>
              <Button onClick={onConfirm} disabled={busy || conflict || !result || !reviewed || !!errors.length} data-testid="button-confirm">{confirm.isPending ? "Confirming..." : "Confirm"}</Button>
            </DialogFooter>
          </>}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default LeaseChangePanel;
