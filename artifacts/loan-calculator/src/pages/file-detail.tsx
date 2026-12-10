import { rentalAssessment, assessmentPaymentSaveValues, calculateOperatingLeaseAssessment, assessmentAnswersForReview } from "@/lib/lease-assessment-values";
import { leaseCreationMode } from "@/lib/lease-form-updates";
import { DEFAULT_LOAN_INTEREST_METHOD } from "@workspace/amortization";
import { useAuth } from "@/hooks/use-auth";
import { leaseScheduleSupportIssue, lesseeEndingAmount, type LeaseEndingTerms } from "@workspace/amortization";
import { Fragment, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { useRoute, useLocation } from "wouter";
import { Link } from "wouter";
import { useGetFile, getGetFileQueryKey, useGetClient, useGetLoan, useListFiles, useListLoans, useCreateLoan, useDeleteLoan, useUpdateLoan, useUpdateFile, useRollForwardFile, useListMasterAgreements, useCreateMasterAgreement, useUpdateMasterAgreement, useDeleteMasterAgreement, getGetLoanQueryKey, getGetLoanQueryOptions, getGetFvDecisionHistoryQueryOptions, getListFilesQueryKey, getListLoansQueryKey, getListMasterAgreementsQueryKey, type MasterAgreement } from "@workspace/api-client-react";
import { LoanListLoadState } from "@/components/loan-list-load-state";
import { queryClient } from "@/lib/queryClient";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import ConfirmDialog from "@/components/confirm-dialog";
import { CounterpartyCombobox } from "@/components/counterparty-combobox";
import { LoanFormFields, validateLoanForm, deriveFirstPaymentDate, type LoanFormState, type LoanFormMode } from "@/components/loan-form-fields";
import { AgreementNumberField } from "@/components/agreement-number-field";
import { FileReferenceField } from "@/components/file-reference-field";
import { ArrowLeft, ArrowRight, Plus, Trash2, Calculator, FileSpreadsheet, Calendar, Pencil, CheckCircle2, XCircle, ShieldCheck, AlertTriangle, FileText, Landmark, Receipt, Wallet, CalendarPlus, LayoutGrid, Table as TableIcon, ChevronDown, Search, Layers } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/page-header";
import { yearEndFileSubtitle } from "@/lib/year-end-file-heading";
import { useMemo } from "react";
import { buildYearlyStraightLine } from "@/lib/straight-line";
import { OperatingLeaseCardTerms } from "@/components/operating-lease-card-terms";
import { exportFileWorkpapersPdf, exportFileWorkpapersXlsx, exportFileLeadSheetPdf, exportFileLeadSheetXlsx } from "@/lib/workpaper-export";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { runFileDiagnostics } from "@/lib/diagnostics";
import { FindingsList } from "@/components/review-findings";
import { formatCurrency } from "@/lib/format";
import { currentDebtPortion } from "@/lib/debt-classification";
import { notifyExcelError } from "@/lib/excel-download-error";
import { toast } from "@/hooks/use-toast";
import { getErrorMessage } from "@/lib/errors";
import { format, addYears, addMonths, isAfter, parseISO } from "date-fns";
import {
  buildFileSummary,
  calculateBookedSchedule,
  effectiveLoanRate,
  usesFairValue,
  computeMaturityDate,
  type FileSummary,
  type LoanSummary,
  type CapitalLeaseSummary,
  type OperatingLeaseSummary,
  isOperatingLeaseLoan,
  hydrateLinkedAgreementPredecessors,
} from "@/lib/aspe-utils";
import CapitalLeaseAssessment, { formatAssetType, parseAssetType, type AssessmentResult, type StraightLineAnswers, type AssessmentAnswers, type ImportedEstimates } from "@/components/capital-lease-assessment";
import ImportDocumentDialog from "@/components/import-document-dialog";
import { importedLoanDurations, validImportMonths } from "@/lib/import-durations";
import type { DocumentImportResult, DocumentImportResultUnresolvedRateFindingsItem } from "@workspace/api-client-react";
import { FileUp } from "lucide-react";
import { importedEventsToInputs, type ConfirmedImportEvent } from "@/lib/import-events";
import ModificationAssessment, { type ModificationAssessmentValue } from "@/components/modification-assessment";
import { usePredecessorGraph } from "@/hooks/use-predecessor-graph";
import { buildDisclosureModel, type DisclosureModel, DisclosureEvidenceError } from "@/lib/disclosure-model";
import { downloadPresentationDisclosureDocx, downloadPresentationDisclosurePdf } from "@/lib/disclosure-export";

import { LeaseSaveStatus } from "@/components/lease-save-status";
import { LeaseCalculationAvailability } from "@/components/lease-calculation-availability";
import { reconciliationForExport } from "@/lib/reconciliation-export";

function groupByCounterparty<T extends { counterparty: string | null }>(
  items: T[],
  getAmount?: (item: T) => number,
): Array<{ key: string; label: string; items: T[] }> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = item.counterparty?.trim() || "__other__";
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  return Array.from(groups.entries())
    .map(([key, groupItems]) => ({
      key,
      label: key === "__other__" ? "Other" : key,
      items: getAmount
        ? [...groupItems].sort((a, b) => getAmount(b) - getAmount(a))
        : groupItems,
    }))
    .sort((a, b) => {
      if (a.key === "__other__") return 1;
      if (b.key === "__other__") return -1;
      if (getAmount) {
        const totalA = a.items.reduce((s, i) => s + getAmount(i), 0);
        const totalB = b.items.reduce((s, i) => s + getAmount(i), 0);
        if (totalA !== totalB) return totalB - totalA;
      }
      return a.label.localeCompare(b.label);
    });
}

function makeBlankLoanForm(): LoanFormState {
  return {
    name: "",
    description: "",
    counterparty: null,
    isCapitalLease: false,
    principal: 0,
    downPayment: 0,
    interestRate: 0,
    rateType: "fixed",
    rateBenchmark: null,
    contractualPrimeName: null,
    benchmarkEquivalentToContractualPrime: false,
    rateSpread: null,
    rateResetFrequency: null,
    rateEffectiveConvention: null,
    ratePaymentTreatment: null,
    initialFvRateAssumption: null,
    amortizationYears: 0,
    termYears: 0,
    startDate: "",
    paymentFrequency: "monthly",
    interestMethod: DEFAULT_LOAN_INTEREST_METHOD,
    paymentTiming: "end",
    graceTermMode: "included",
    firstPaymentDate: "",
    firstPaymentDateDerived: true,
    semiMonthlyFirstDueDay: undefined,
    semiMonthlySecondDueDay: undefined,
    ioMonths: 0,
    graceMonths: 0,
    graceInterestTreatment: "capitalized",
    balloonPayment: 0,
    transferOfOwnership: false,
    bargainPurchaseOption: false,
    leaseTermPct: 0,
    pvPctFairValue: 0,
    fairValue: 0,
    specializedAsset: false,
    assetDescription: "",
    assetCost: 0,
    assetUsefulLife: 0,
    capitalLeaseRationale: "",
    monthlyPayment: undefined,
    paymentOverride: undefined,
    firstPaymentAmount: undefined,
    termMonths: undefined,
    isOfficeProperty: false,
    freeRentMonths: 0,
    rentEscalationRate: 0,
    rentSteps: [],
    tenantImprovementAllowance: 0,
    otherInducements: 0,
    inducementReceivedInCash: false,
    covenantViolation: false,
    fvRate: undefined,
    fvDecision: undefined,
    fvDecisionNote: "",
    securityClauses: [],
    collateralType: "",
    collateralDescription: "",
    collateralDepreciableCost: 0,
    collateralLandCost: 0,
    collateralInServiceDate: "",
    collateralMethod: "straight_line",
    collateralUsefulLifeYears: 0,
    collateralDecliningRate: 0,
    collateralSalvageValue: 0,
  };
}

export default function FileDetail() {
  const { canWrite, canDelete } = useAuth();
  const [, setLocation] = useLocation();
  const [_, params] = useRoute("/client/:id/file/:fileId");
  const clientId = params?.id ?? "";
  const fileId = params?.fileId ?? "";

  const [createOpen, setCreateOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editingLoanId, setEditingLoanId] = useState<string | null>(null);
  const [importFindings, setImportFindings] = useState<DocumentImportResultUnresolvedRateFindingsItem[]>([]);
  const [loanTab, setLoanTab] = useState("loans");
  const [editFileName, setEditFileName] = useState("");
  const [editFileYearEnd, setEditFileYearEnd] = useState("");
  const [editTrivialThreshold, setEditTrivialThreshold] = useState<number | undefined>(undefined);
  const [editMateriality, setEditMateriality] = useState<number | undefined>(undefined);
  const [assessmentOpen, setAssessmentOpen] = useState(false);
  const [assessmentResult, setAssessmentResult] = useState<AssessmentResult | null>(null);
  const [reviewingFormAssessment, setReviewingFormAssessment] = useState(false);
  const [importedAssessmentEntryStep, setImportedAssessmentEntryStep] = useState<0 | 1>(1);
  const [operatingDialogOpen, setOperatingDialogOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [operatingLeaseResult, setOperatingLeaseResult] = useState<AssessmentResult | null>(null);
  const [operatingStartDate, setOperatingStartDate] = useState("");
  const [operatingCounterparty, setOperatingCounterparty] = useState<string | null>(null);
  const [rollForwardOpen, setRollForwardOpen] = useState(false);
  const [newYearEnd, setNewYearEnd] = useState("");
  const [rfName, setRfName] = useState("");
  const [rfTrivialThreshold, setRfTrivialThreshold] = useState("");
  const [rfMateriality, setRfMateriality] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [pendingSourceDoc, setPendingSourceDoc] = useState<{ id: string; name: string } | null>(null);
  const [importedAnswers, setImportedAnswers] = useState<AssessmentAnswers | undefined>(undefined);
  const [importedStraightLine, setImportedStraightLine] = useState<StraightLineAnswers | undefined>(undefined);
  const [importedNotes, setImportedNotes] = useState<Record<string, string> | null>(null);
  const [importedPercentageRent, setImportedPercentageRent] = useState<string | null>(null);
  const [importedEstimates, setImportedEstimates] = useState<ImportedEstimates | null>(null);
  const [confirmedImportedEvents, setConfirmedImportedEvents] = useState<ConfirmedImportEvent[]>([]);

  const [form, setForm] = useState<LoanFormState>(() => makeBlankLoanForm());
  // Master agreement the loan being created/edited belongs to (null = standalone).
  const [formMasterId, setFormMasterId] = useState<string | null>(null);
  const [modification, setModification] = useState<ModificationAssessmentValue>({
    predecessorAgreementId: null,
    modificationEffectiveDate: null,
    modificationAssessment: null,
    valid: true,
  });

  // Master agreement create/edit dialog state.
  const [masterDialogOpen, setMasterDialogOpen] = useState(false);
  const [editingMasterId, setEditingMasterId] = useState<string | null>(null);
  const [masterForm, setMasterForm] = useState({
    lender: "",
    description: "",
    facilityLimit: "" as string,
    securityDescription: "",
    covenantDescription: "",
  });
  const [deleteMasterTarget, setDeleteMasterTarget] = useState<string | null>(null);
  const [deleteMasterOpen, setDeleteMasterOpen] = useState(false);
  // When importing a master agreement PDF, holds the facilities awaiting creation.
  const [pendingMasterImport, setPendingMasterImport] = useState<{
    result: DocumentImportResult;
    facilityIndexes: number[];
  } | null>(null);

  const [loanView, setLoanView] = useState<"cards" | "table">("cards");
  const [summaryView, setSummaryView] = useState<"combined" | "byloan">("combined");
  const [loanSort, setLoanSort] = useState("default");
  const [loanSearch, setLoanSearch] = useState("");
  const [showMatured, setShowMatured] = useState(false);

  const { data: file } = useGetFile(fileId);
  const { data: client } = useGetClient(clientId);
  const { data: loans, isPending: loansLoading, isError: loansError, isFetching: loansFetching, refetch: refetchLoans } = useListLoans(fileId);
  const { data: masters } = useListMasterAgreements(fileId);
  const fvDecisionHistoryQueries = useQueries({
    queries: (loans ?? []).map((loan) => getGetFvDecisionHistoryQueryOptions(loan.id)),
  });
  const fvDecisionHistoryByLoanId = useMemo(() => {
    const map = new Map<string, any>();
    (loans ?? []).forEach((loan, index) => {
      if (fvDecisionHistoryQueries[index].data) {
        map.set(loan.id, fvDecisionHistoryQueries[index].data);
      }
    });
    return map;
  }, [loans, fvDecisionHistoryQueries]);

  const {
    predecessors: linkedPredecessors,
    isReady: reportingTransitionsReady,
    error: reportingTransitionsError,
  } = usePredecessorGraph(loans, clientId);
  const reportingLoans = useMemo(() => {
    const hydrated = hydrateLinkedAgreementPredecessors(loans ?? [], linkedPredecessors);
    return hydrated.map(loan => ({
      ...loan,
      fvDecisionHistory: fvDecisionHistoryByLoanId.get(loan.id)
    }));
  }, [loans, linkedPredecessors, fvDecisionHistoryByLoanId]);
  const reportingLoanById = useMemo(
    () => new Map(reportingLoans.map((agreement) => [agreement.id, agreement])),
    [reportingLoans],
  );
  const withPredecessor = (agreement: any) => reportingLoanById.get(agreement.id) ?? agreement;

  const formMode: LoanFormMode = (() => {
    if (!editingLoanId) return leaseCreationMode(form.isCapitalLease, assessmentResult?.isCapitalLease === true);
    const loan = loans?.find((l) => l.id === editingLoanId);
    if (!loan) return "loan";
    if (loan.isCapitalLease) return "capital_lease";
    if (isOperatingLeaseLoan(loan)) return "operating_lease";
    return "loan";
  })();

  const openEditLoan = (loan: any) => {
    setEditingLoanId(loan.id);
    setFormMasterId(loan.masterAgreementId ?? null);
    setModification({
      predecessorAgreementId: loan.predecessorAgreementId ?? null,
      modificationEffectiveDate: loan.modificationEffectiveDate ?? null,
      modificationAssessment: loan.modificationAssessment ?? null,
      valid: !loan.predecessorAgreementId || !!loan.modificationAssessment,
    });
    setForm({
      name: loan.name,
      description: loan.description ?? "",
      fileReference: loan.fileReference ?? "",
      agreementNumber: loan.agreementNumber ?? "",
      counterparty: loan.counterparty ?? null,
      isCapitalLease: loan.isCapitalLease,
      principal: Number(loan.principal),
      downPayment: Number(loan.downPayment ?? 0),
      interestRate: Number(loan.interestRate),
      rateType: loan.rateType ?? "fixed",
      rateBenchmark: loan.rateBenchmark ?? null,
      contractualPrimeName: loan.contractualPrimeName ?? null,
      benchmarkEquivalentToContractualPrime: loan.benchmarkEquivalentToContractualPrime === true,
      rateSpread: loan.rateSpread != null ? Number(loan.rateSpread) : null,
      rateResetFrequency: loan.rateResetFrequency ?? null,
      rateEffectiveConvention: loan.rateEffectiveConvention ?? null,
      ratePaymentTreatment: loan.ratePaymentTreatment ?? null,
      initialFvRateAssumption: loan.initialFvRateAssumption ?? null,
      amortizationYears: loan.amortizationYears,
      termYears: loan.termYears,
      startDate: loan.startDate.split("T")[0],
      paymentFrequency: loan.paymentFrequency as any,
      interestMethod: loan.interestMethod ?? "periodic",
      paymentTiming: loan.paymentTiming ?? "end",
      graceTermMode: loan.graceTermMode ?? "included",
      firstPaymentDate: loan.firstPaymentDate ? loan.firstPaymentDate.split("T")[0] : "",
      firstPaymentDateDerived: false,
      semiMonthlyFirstDueDay: loan.semiMonthlyFirstDueDay ?? undefined,
      semiMonthlySecondDueDay: loan.semiMonthlySecondDueDay ?? undefined,
      ioMonths: loan.ioMonths,
      graceMonths: loan.graceMonths ?? 0,
      graceInterestTreatment: (loan.graceInterestTreatment as "capitalized" | "none") ?? "capitalized",
      balloonPayment: Number(loan.balloonPayment),
      transferOfOwnership: loan.transferOfOwnership,
      bargainPurchaseOption: loan.bargainPurchaseOption,
      leaseTermPct: Number(loan.leaseTermPct),
      pvPctFairValue: Number(loan.pvPctFairValue),
      fairValue: Number(loan.fairValue ?? 0),
      specializedAsset: loan.specializedAsset,
      assetDescription: loan.assetDescription ?? "",
      assetCost: Number(loan.assetCost ?? 0),
      assetUsefulLife: loan.assetUsefulLife ?? 0,
      capitalLeaseRationale: loan.capitalLeaseRationale ?? "",
      monthlyPayment: loan.monthlyPayment != null ? Number(loan.monthlyPayment) : undefined,
      paymentOverride: loan.paymentOverride != null ? Number(loan.paymentOverride) : undefined,
      firstPaymentAmount: loan.firstPaymentAmount != null ? Number(loan.firstPaymentAmount) : undefined,
      leaseEndingTerms: loan.leaseEndingTerms as LeaseEndingTerms | null,
      termMonths: loan.termMonths ?? undefined,
      isOfficeProperty: loan.isOfficeProperty ?? false,
      freeRentMonths: loan.freeRentMonths ?? 0,
      rentEscalationRate: Number(loan.rentEscalationRate ?? 0),
      rentSteps: (loan.rentSteps as Array<{ fromYear: number; toYear: number; monthlyRent: number }> | undefined) ?? [],
      tenantImprovementAllowance: Number(loan.tenantImprovementAllowance ?? 0),
      otherInducements: Number(loan.otherInducements ?? 0),
      inducementReceivedInCash: loan.inducementReceivedInCash ?? false,
      covenantViolation: loan.covenantViolation ?? false,
      fvRate: loan.fvRate != null ? Number(loan.fvRate) : undefined,
      fvDecision: loan.fvDecision as "use_fv" | "trivial" | "immaterial" | undefined,
      fvDecisionNote: loan.fvDecisionNote ?? "",
      securityClauses: (loan.securityClauses as string[] | undefined) ?? [],
      collateralType: loan.collateralType ?? "",
      collateralDescription: loan.collateralDescription ?? "",
      collateralDepreciableCost: Number(loan.collateralDepreciableCost ?? 0),
      collateralLandCost: Number(loan.collateralLandCost ?? 0),
      collateralInServiceDate: loan.collateralInServiceDate ? loan.collateralInServiceDate.split("T")[0] : "",
      collateralMethod: loan.collateralMethod ?? "straight_line",
      collateralUsefulLifeYears: loan.collateralUsefulLifeYears ?? 0,
      collateralDecliningRate: Number(loan.collateralDecliningRate ?? 0),
      collateralSalvageValue: Number(loan.collateralSalvageValue ?? 0),
    });
    setCreateOpen(true);
  };

  const [importedLeaseMeta, setImportedLeaseMeta] = useState<{ name: string; lessor: string | null; startDate: string; agreementNumber?: string | null } | null>(null);
  const [operatingAgreementNumber, setOperatingAgreementNumber] = useState("");
  const [operatingFileReference, setOperatingFileReference] = useState("");

  const handleImportedLoan = (result: DocumentImportResult, events: ConfirmedImportEvent[] = []) => {
    const f = result.loan;
    setPendingSourceDoc(
      result.documentId ? { id: result.documentId, name: result.documentName ?? "document.pdf" } : null,
    );
    setConfirmedImportedEvents(events);
    setImportFindings(result.unresolvedRateFindings || []);
    const validFreqs = ["monthly", "semi-monthly", "bi-weekly", "weekly"] as const;
    const freq = validFreqs.find((v) => v === f?.paymentFrequency) ?? "monthly";
    setForm({
      ...makeBlankLoanForm(),
      name: f?.name ?? "",
      agreementNumber: f?.agreementNumber ?? "",
      description: f?.securityDescription ?? "",
      counterparty: f?.lender ?? null,
      principal: f?.principal ?? 0,
      downPayment: f?.downPayment ?? 0,
      interestRate: f?.interestRate ?? "",
      // Do not flatten "prime + spread" into the imported current rate.  The
      // rate form intentionally leaves missing contractual reset evidence for
      // the reviewer to complete before the atomic create request is sent.
      rateType: f?.primeSpread != null ? "prime_linked" : "fixed",
      rateBenchmark: f?.primeSpread != null ? "boc_v80691311" : null,
      contractualPrimeName: null,
      benchmarkEquivalentToContractualPrime: false,
      rateSpread: f?.primeSpread ?? null,
      rateResetFrequency: null,
      rateEffectiveConvention: null,
      ratePaymentTreatment: null,
      initialFvRateAssumption: null,
      ...importedLoanDurations(f),
      startDate: f?.startDate ?? "",
      paymentFrequency: freq,
      interestMethod: f?.interestMethod ?? DEFAULT_LOAN_INTEREST_METHOD,
      importedInterestNote: f?.interestMethod && f.interestMethodQuote ? `Document: “${f.interestMethodQuote}”` : `Default used. ${f?.interestMethodQuote ? `Check the clause: “${f.interestMethodQuote}”` : "No clear interest calculation was found in the document."}`,
      paymentTiming: f?.paymentTiming ?? "end",
      graceTermMode: f?.graceTermMode ?? "included",
      firstPaymentDate: f?.firstPaymentDate ?? deriveFirstPaymentDate(f?.startDate ?? "", f?.paymentTiming ?? "end", f?.graceMonths ?? 0, freq, f?.semiMonthlyFirstDueDay ?? undefined, f?.semiMonthlySecondDueDay ?? undefined),
      firstPaymentDateDerived: !f?.firstPaymentDate,
      semiMonthlyFirstDueDay: f?.semiMonthlyFirstDueDay ?? undefined,
      semiMonthlySecondDueDay: f?.semiMonthlySecondDueDay ?? undefined,
      ioMonths: f?.interestOnlyMonths ?? 0,
      graceMonths: f?.graceMonths ?? 0,
      graceInterestTreatment: (f?.graceInterestTreatment as "capitalized" | "none") ?? "capitalized",
      balloonPayment: f?.balloonPayment ?? 0,
      paymentOverride: f?.paymentAmount ?? undefined,
    });
    setEditingLoanId(null);
    setFormMasterId(null);
    setModification({ predecessorAgreementId: null, modificationEffectiveDate: null, modificationAssessment: null, valid: true });
    setCreateOpen(true);
  };

  const handleImportedLease = (result: DocumentImportResult, initialStep: 0 | 1 = 1) => {
    setReviewingFormAssessment(false);
    setImportedAssessmentEntryStep(initialStep);
    const f = result.lease;
    setPendingSourceDoc(
      result.documentId ? { id: result.documentId, name: result.documentName ?? "document.pdf" } : null,
    );
    const termMonths = f?.termMonths ?? 0;
    const economicLife = f?.economicLifeYears ?? 0;
    const answers: AssessmentAnswers = {
      transferOfOwnership: f?.transferOfOwnership ?? false,
      bargainPurchaseOption: f?.bargainPurchaseOption ?? false,
      leaseTermPct:
        economicLife > 0 && termMonths > 0
          ? Math.round(((termMonths / 12) / economicLife) * 1000) / 10
          : 0,
      pvPctFairValue: 0,
      fairValue: f?.fairValue ?? 0,
      specializedAsset: f?.specializedAsset ?? false,
      assetType: parseAssetType(f?.assetType ?? ""),
      economicLife,
      termMonths,
      monthlyPayment: f?.monthlyPayment ?? 0,
      firstPaymentAmount: f?.firstPaymentAmount ?? null,
      downPayment: f?.downPayment ?? 0,
      interestRate: f?.interestRate ?? 0,
      paymentAtBeginning: f?.paymentAtBeginning ?? false,
      paymentIncludesTax: false,
      taxType: "none",
      taxRate: 0,
      buyoutForImplicitRate: f?.buyoutAmount ?? 0,
      rentSteps: (f?.rentSteps ?? []).map(s => ({ fromYear: s.fromYear, toYear: s.toYear, monthlyRent: s.monthlyRent })),
      freeRentMonths: f?.freeRentMonths ?? 0,
      leaseEndingTerms: f?.leaseEndingTerms as unknown as LeaseEndingTerms | null ?? {
        version: 1, kind: "unresolved", amount: null, basis: "stated", source: "",
        settlementMonth: termMonths || null, issues: [], status: "draft", taxTreatment: "unresolved",
      },
    };
    answers.paymentIncludesTax = answers.leaseEndingTerms?.taxTreatment === "recoverable";
    answers.taxRate = answers.leaseEndingTerms?.taxRate ?? 0;
    if (answers.leaseEndingTerms && !answers.leaseEndingTerms.commencement) {
      answers.leaseEndingTerms = { ...answers.leaseEndingTerms, commencement: {
        date: f?.startDate ?? "", basis: f?.startDate ? "stated" : "inferred", confirmed: false,
        source: f?.fieldNotes?.startDate ?? (f?.startDate ? "Start date read from the agreement." : "Enter and confirm the lease start date."),
      } };
    }
    setImportedAnswers(answers);
    const hasSLData =
      (f?.freeRentMonths ?? 0) > 0 ||
      (f?.tenantImprovementAllowance ?? 0) > 0 ||
      (f?.rentSteps?.length ?? 0) > 0 ||
      (f?.camMonthly ?? 0) > 0;
    setImportedStraightLine(
      hasSLData
        ? {
            freeRentMonths: f?.freeRentMonths ?? 0,
            rentEscalationRate: 0,
            rentSteps: (f?.rentSteps ?? []).map((s) => ({
              fromYear: s.fromYear,
              toYear: s.toYear,
              monthlyRent: s.monthlyRent,
            })),
            tenantImprovementAllowance: f?.tenantImprovementAllowance ?? 0,
            otherInducements: 0,
            inducementReceivedInCash: false,
            camMonthly: f?.camMonthly ?? 0,
          }
        : undefined,
    );
    setImportedLeaseMeta({
      name: f?.name ?? "",
      agreementNumber: f?.agreementNumber,
      lessor: f?.lessor ?? null,
      startDate: f?.startDate || (f?.leaseEndingTerms as { commencement?: { date?: string } } | undefined)?.commencement?.date || "",
    });
    setImportedNotes(f?.fieldNotes ?? null);
    setImportedEstimates(f?.estimates ?? null);
    setImportedPercentageRent(f?.percentageRentNote ?? null);
    setAssessmentOpen(true);
  };

  const reportingMaturity = (loan: any): Date => {
    const changes = loan.leaseChanges?.filter((c: { effectiveDate: string }) => c.effectiveDate <= (file?.fiscalYearEnd ?? ""));
    if (loan.isCapitalLease && changes?.length) {
      return calculateBookedSchedule({ ...loan, leaseChanges: changes }).schedule.at(-1)?.date
        ?? computeMaturityDate(loan.startDate, loan.termYears, loan.termMonths);
    }
    return computeMaturityDate(loan.startDate, loan.termYears, loan.termMonths);
  };

  const getStatusBadges = (loan: any): { label: string; cls: string; tooltip: string }[] => {
    const badges: { label: string; cls: string; tooltip: string }[] = [];
    if (loan.predecessorAgreementId && !loan.modificationAssessment) {
      badges.push({ label: "Assessment required", cls: "text-amber-800 bg-amber-100", tooltip: "This agreement is linked to a predecessor but its renewal/modification assessment is unresolved. Edit it to complete the evidence and accountant conclusion." });
    }
    if (!file?.fiscalYearEnd || !loan.startDate) return badges;
    const fye = parseISO(file.fiscalYearEnd);
    const windowEnd = addYears(fye, 1);
    const isOperatingLease = isOperatingLeaseLoan(loan);
    const maturity = reportingMaturity(loan);
    if (isNaN(maturity.getTime())) return badges;

    if (isOperatingLease) {
      if (!isAfter(maturity, fye)) {
        badges.push({ label: "Expired", cls: "text-slate-600 bg-slate-100", tooltip: `Lease term ended ${format(maturity, "MMM d, yyyy")}, on or before this fiscal year end` });
      } else if (!isAfter(maturity, windowEnd)) {
        badges.push({ label: "Expires ≤ 1 yr", cls: "text-amber-800 bg-amber-100", tooltip: `Lease term ends ${format(maturity, "MMM d, yyyy")}, within 12 months of the fiscal year end` });
      }
      return badges;
    }

    if (loan.covenantViolation) {
      badges.push({ label: "Covenant Violation", cls: "text-red-700 bg-red-100", tooltip: "A financial covenant has been violated — the counterparty can demand repayment, so the entire obligation is classified as current" });
    }
    if (loan.leaseChanges?.some((c: { kind: string; effectiveDate: string }) => c.kind === "buyout" && c.effectiveDate <= file.fiscalYearEnd)) {
      badges.push({ label: "Settled", cls: "text-slate-600 bg-slate-100", tooltip: `Actual lease buyout recorded ${format(maturity, "MMM d, yyyy")}; no future lease obligation remains` });
      return badges;
    }
    if (!isAfter(maturity, fye)) {
      badges.push({ label: "Matured", cls: "text-slate-600 bg-slate-100", tooltip: `Fully matured ${format(maturity, "MMM d, yyyy")}, on or before this fiscal year end` });
      return badges;
    }
    if (!isAfter(maturity, windowEnd)) {
      badges.push({ label: "Matures ≤ 1 yr", cls: "text-amber-800 bg-amber-100", tooltip: `Matures ${format(maturity, "MMM d, yyyy")} — within 12 months of year end, so the balance is fully current` });
      if (Number(loan.balloonPayment ?? 0) > 0) {
        badges.push({ label: "Balloon due", cls: "text-rose-700 bg-rose-100", tooltip: `Balloon payment of ${formatCurrency(Number(loan.balloonPayment))} due at maturity within the next 12 months` });
      }
    }
    if ((loan.ioMonths ?? 0) > 0) {
      const ioEnd = addMonths(parseISO(loan.startDate), loan.ioMonths);
      if (isAfter(ioEnd, fye)) {
        badges.push({ label: "Interest-only", cls: "text-slate-700 bg-slate-200", tooltip: `In its interest-only period until ${format(ioEnd, "MMM d, yyyy")} — no principal reduction yet` });
      }
    }
    return badges;
  };

  const isMaturedLoan = (loan: any): boolean => {
    if (!file?.fiscalYearEnd || !loan.startDate) return false;
    const maturity = reportingMaturity(loan);
    if (isNaN(maturity.getTime())) return false;
    return !isAfter(maturity, parseISO(file.fiscalYearEnd));
  };
  const maturedCount = (loans ?? []).filter(isMaturedLoan).length;

  const renderStatusBadges = (loan: any) =>
    getStatusBadges(loan).map((b) => (
      <Tooltip key={b.label}>
        <TooltipTrigger asChild>
          <span tabIndex={0} className={`inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded whitespace-nowrap cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${b.cls}`}>
            {b.label}
            <span className="sr-only">: {b.tooltip}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-64">{b.tooltip}</TooltipContent>
      </Tooltip>
    ));

  const createLoan = useCreateLoan({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: [`/api/files/${fileId}/loans`] });
        setCreateOpen(false);
        setForm(makeBlankLoanForm());
        setPendingSourceDoc(null);
        setConfirmedImportedEvents([]);
      },
      onError: (err) => {
        toast({ title: "Couldn't save loan", description: getErrorMessage(err), variant: "destructive" });
      },
    },
  });

  const deleteLoan = useDeleteLoan({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: [`/api/files/${fileId}/loans`] });
        setDeleteOpen(false);
        setDeleteTarget(null);
      },
      onError: (err) => {
        toast({ title: "Couldn't delete loan", description: getErrorMessage(err), variant: "destructive" });
      },
    },
  });

  const updateLoan = useUpdateLoan({
    mutation: {
      onSuccess: (_data, variables) => {
        queryClient.invalidateQueries({ queryKey: [`/api/files/${fileId}/loans`] });
        queryClient.invalidateQueries({ queryKey: [`/api/loans/${variables.id}`] });
        setCreateOpen(false);
        setEditingLoanId(null);
      },
      onError: (err: any) => {
        if (err?.response?.status === 409 && err?.response?.data?.error?.includes("modification")) {
          toast({
            title: "Modification assessment required",
            description: "Existing prime-linked loans with applied history cannot directly change spread, reset basis, frequency, convention, treatment, or equivalence. To make these changes, you must initiate a modification assessment (Task 30). Ordinary overrides/restores remain available in the rate timeline.",
            variant: "destructive",
            duration: 10000,
          });
        } else {
          toast({ title: "Couldn't save changes", description: getErrorMessage(err), variant: "destructive" });
        }
      },
    },
  });

  const updateFile = useUpdateFile({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: [`/api/files/${fileId}`] });
        queryClient.invalidateQueries({ queryKey: [`/api/clients/${clientId}/files`] });
        // Loans carry a copy of the file's fiscal year end, which the server
        // syncs on update — refetch them so schedules recompute.
        queryClient.invalidateQueries({ queryKey: [`/api/files/${fileId}/loans`] });
        queryClient.invalidateQueries({
          predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("/api/loans/"),
        });
        setEditOpen(false);
      },
      onError: (err) => {
        toast({ title: "Couldn't update file", description: getErrorMessage(err), variant: "destructive" });
      },
    },
  });

  const invalidateMasters = () =>
    queryClient.invalidateQueries({ queryKey: getListMasterAgreementsQueryKey(fileId) });

  const createMaster = useCreateMasterAgreement({
    mutation: {
      onError: (err) => {
        toast({ title: "Couldn't save master agreement", description: getErrorMessage(err), variant: "destructive" });
      },
    },
  });

  const updateMaster = useUpdateMasterAgreement({
    mutation: {
      onSuccess: () => {
        invalidateMasters();
        setMasterDialogOpen(false);
        setEditingMasterId(null);
      },
      onError: (err) => {
        toast({ title: "Couldn't save master agreement", description: getErrorMessage(err), variant: "destructive" });
      },
    },
  });

  const deleteMaster = useDeleteMasterAgreement({
    mutation: {
      onSuccess: () => {
        invalidateMasters();
        // Facilities under the deleted master become standalone loans.
        queryClient.invalidateQueries({ queryKey: [`/api/files/${fileId}/loans`] });
        setDeleteMasterOpen(false);
        setDeleteMasterTarget(null);
      },
      onError: (err) => {
        toast({ title: "Couldn't delete master agreement", description: getErrorMessage(err), variant: "destructive" });
      },
    },
  });

  const openCreateMaster = () => {
    setEditingMasterId(null);
    setMasterForm({ lender: "", description: "", facilityLimit: "", securityDescription: "", covenantDescription: "" });
    setMasterDialogOpen(true);
  };

  const openEditMaster = (m: MasterAgreement) => {
    setEditingMasterId(m.id);
    setMasterForm({
      lender: m.lender,
      description: m.description ?? "",
      facilityLimit: m.facilityLimit != null ? String(Number(m.facilityLimit)) : "",
      securityDescription: m.securityDescription ?? "",
      covenantDescription: m.covenantDescription ?? "",
    });
    setMasterDialogOpen(true);
  };

  const saveMaster = () => {
    const limit = masterForm.facilityLimit.trim() === "" ? null : Number(masterForm.facilityLimit);
    if (limit != null && (!Number.isFinite(limit) || limit <= 0)) {
      toast({ title: "Invalid facility limit", description: "Enter a positive amount or leave it blank.", variant: "destructive" });
      return;
    }
    const body = {
      lender: masterForm.lender.trim(),
      description: masterForm.description.trim() || null,
      facilityLimit: limit,
      securityDescription: masterForm.securityDescription.trim() || null,
      covenantDescription: masterForm.covenantDescription.trim() || null,
    };
    if (editingMasterId) {
      updateMaster.mutate({ id: editingMasterId, data: body });
    } else {
      createMaster.mutate(
        { id: fileId, data: body },
        {
          onSuccess: () => {
            invalidateMasters();
            setMasterDialogOpen(false);
          },
        },
      );
    }
  };

  // Import flow: create the master agreement plus its selected facilities in one go.
  const handleImportedMaster = (result: DocumentImportResult, facilityIndexes: number[]) => {
    const selected = (result.facilities ?? []).filter((_, i) => facilityIndexes.includes(i));
    if (selected.some(f => !validImportMonths(f.termMonths) || !validImportMonths(f.amortizationMonths))) {
      toast({ title: "Review each selected facility’s term and amortization before creating it.", variant: "destructive" });
      return;
    }
    const m = result.masterAgreement;
    createMaster.mutate(
      {
        id: fileId,
        data: {
          lender: m?.lender?.trim() || "Unknown lender",
          description: m?.description ?? null,
          facilityLimit: m?.facilityLimit ?? null,
          securityDescription: m?.securityDescription ?? null,
          covenantDescription: m?.covenantDescription ?? null,
          sourceDocumentId: result.documentId ?? null,
          sourceDocumentName: result.documentName ?? null,
        },
      },
      {
        onSuccess: async (created) => {
          const facilities = (result.facilities ?? []).filter((_, i) => facilityIndexes.includes(i));
          let failures = 0;
          for (const f of facilities) {
            const validFreqs = ["monthly", "semi-monthly", "bi-weekly", "weekly"] as const;
            const freq = validFreqs.find((v) => v === f.paymentFrequency) ?? "monthly";
            try {
              await createLoan.mutateAsync({
                id: fileId,
                data: {
                  name: f.name ?? "Facility",
                  counterparty: f.lender ?? m?.lender ?? null,
                  // Copy security wording onto the facility itself (facility's own
                  // wording wins; else inherit the master's) so it survives a later
                  // master deletion/unlink.
                  securityClauses: f.securityDescription
                    ? [f.securityDescription]
                    : m?.securityDescription
                      ? [m.securityDescription]
                      : undefined,
                  isCapitalLease: false,
                  principal: f.principal ?? 0,
                  agreementNumber: f.agreementNumber ?? null,
                  downPayment: f.downPayment ?? 0,
                  interestRate: f.interestRate ?? 0,
                   rateType: f.primeSpread != null ? "prime_linked" : "fixed",
                   rateBenchmark: f.primeSpread != null ? "boc_v80691311" : null,
                   // Extraction cannot infer a lender-prime/reset convention:
                   // leave these unresolved rather than creating a fixed loan.
                   contractualPrimeName: null,
                   benchmarkEquivalentToContractualPrime: false,
                   rateSpread: f.primeSpread ?? null,
                   rateResetFrequency: null,
                   rateEffectiveConvention: null,
                   ratePaymentTreatment: null,
                   initialFvRateAssumption: null,
                  amortizationYears: f.amortizationMonths! / 12,
                  termYears: f.termMonths! / 12,
                  startDate: f.startDate ?? file?.fiscalYearEnd ?? "",
                  fiscalYearEnd: file?.fiscalYearEnd ?? "",
                  paymentFrequency: freq,
                  interestMethod: f.interestMethod ?? DEFAULT_LOAN_INTEREST_METHOD,
                  paymentTiming: f.paymentTiming ?? "end",
                  graceTermMode: f.graceTermMode ?? "included",
                  firstPaymentDate: f.firstPaymentDate ?? (deriveFirstPaymentDate(f.startDate ?? file?.fiscalYearEnd ?? "", f.paymentTiming ?? "end", f.graceMonths ?? 0, freq, f.semiMonthlyFirstDueDay ?? undefined, f.semiMonthlySecondDueDay ?? undefined) || null),
                  semiMonthlyFirstDueDay: f.semiMonthlyFirstDueDay ?? null,
                  semiMonthlySecondDueDay: f.semiMonthlySecondDueDay ?? null,
                  ioMonths: f.interestOnlyMonths ?? 0,
                  graceMonths: f.graceMonths ?? 0,
                  graceInterestTreatment: (f.graceInterestTreatment as "capitalized" | "none") ?? "capitalized",
                  balloonPayment: f.balloonPayment ?? 0,
                  paymentOverride: f.paymentAmount ?? null,
                  masterAgreementId: created.id,
                },
              });
            } catch {
              failures += 1;
            }
          }
          invalidateMasters();
          queryClient.invalidateQueries({ queryKey: [`/api/files/${fileId}/loans`] });
          toast({
            title: "Master agreement created",
            description:
              facilities.length === 0
                ? "No facilities were imported — add them from term sheets when ready."
                : failures === 0
                  ? `${facilities.length} ${facilities.length === 1 ? "facility" : "facilities"} created under ${created.lender}. Review each one — some terms may await a term sheet.`
                  : `${facilities.length - failures} of ${facilities.length} facilities created; ${failures} failed (likely missing required terms). Add the rest manually.`,
            variant: failures > 0 ? "destructive" : undefined,
          });
        },
      },
    );
  };

  const rollForward = useRollForwardFile({
    mutation: {
      onSuccess: (data) => {
        queryClient.invalidateQueries({ queryKey: [`/api/clients/${clientId}/files`] });
        setRollForwardOpen(false);
        if (data.idempotent) {
          toast({ title: "File already rolled forward", description: "Navigated to the existing rolled-forward file for this year-end." });
        } else {
          toast({ title: "File rolled forward", description: `Rolled forward ${data.rolledLoanCount} items (${data.skippedLoanCount} fully paid items skipped).` });
        }
        setLocation(`/client/${clientId}/file/${data.id}`);
      },
      onError: (err) => {
        toast({ title: "Couldn't roll forward file", description: getErrorMessage(err), variant: "destructive" });
      },
    },
  });

  const summary = useMemo(() => {
    if (!loans || !file?.fiscalYearEnd || !reportingTransitionsReady) return null;
    return buildFileSummary(reportingLoans as any, file.fiscalYearEnd);
  }, [loans, reportingLoans, reportingTransitionsReady, file]);

  // Prior-year comparatives: only for files created via roll-forward.
  // Resolve prior file authoritatively from the current file's rolledFromId.
  const priorFileId = file?.rolledFromId ?? null;
  const { data: priorFile, isError: priorFileError } = useGetFile(priorFileId ?? "", {
    query: { queryKey: getGetFileQueryKey(priorFileId ?? ""), enabled: !!priorFileId, retry: false },
  });
  const { data: priorLoans, isError: priorLoansError } = useListLoans(priorFile?.id ?? "", {
    query: { queryKey: getListLoansQueryKey(priorFile?.id ?? ""), enabled: !!priorFile },
  });

  const priorInitialLoans = priorFile ? priorLoans : (priorFileId ? (priorFileError ? [] : undefined) : []);
  const {
    predecessors: priorLinkedPredecessors,
    isReady: priorReportingTransitionsReady,
    error: priorPredecessorsGraphError,
  } = usePredecessorGraph(priorInitialLoans, clientId);

  const priorFvDecisionHistoryQueries = useQueries({
    queries: (priorLoans ?? []).map((loan) => getGetFvDecisionHistoryQueryOptions(loan.id)),
  });

  const priorFvDecisionHistoryByLoanId = useMemo(() => {
    const map = new Map<string, any>();
    (priorLoans ?? []).forEach((loan, index) => {
      if (priorFvDecisionHistoryQueries[index].data) {
        map.set(loan.id, priorFvDecisionHistoryQueries[index].data);
      }
    });
    return map;
  }, [priorLoans, priorFvDecisionHistoryQueries]);

  const hydratedPriorLoans = useMemo(() => {
    const hydrated = hydrateLinkedAgreementPredecessors(priorLoans ?? [], priorLinkedPredecessors);
    return hydrated.map(loan => ({
      ...loan,
      fvDecisionHistory: priorFvDecisionHistoryByLoanId.get(loan.id)
    }));
  }, [priorLoans, priorLinkedPredecessors, priorFvDecisionHistoryByLoanId]);

  const priorSummary = useMemo(() => {
    if (!priorFile?.fiscalYearEnd || !priorLoans || !priorReportingTransitionsReady) return null;
    return buildFileSummary(hydratedPriorLoans as any, priorFile.fiscalYearEnd);
  }, [priorFile, priorLoans, priorReportingTransitionsReady, hydratedPriorLoans]);


  const disclosureModel = useMemo<DisclosureModel | DisclosureEvidenceError | null>(() => {
    if (!file?.fiscalYearEnd || !client?.name || !summary) return null;
    if (reportingTransitionsError) return new DisclosureEvidenceError(reportingTransitionsError.message);
    if (!reportingTransitionsReady) return new DisclosureEvidenceError("Required external predecessor evidence is unresolved.");
    if (priorFileId) {
      if (priorFileError) return new DisclosureEvidenceError(`Prior year-end file (${priorFileId}) is missing, deleted, or inaccessible. Comparative figures cannot be safely summarized.`);
      if (priorLoansError) return new DisclosureEvidenceError("Failed to fetch comparative prior-year loans.");
      if (priorPredecessorsGraphError) return new DisclosureEvidenceError(priorPredecessorsGraphError.message);
      if (!priorReportingTransitionsReady) return new DisclosureEvidenceError("Required prior-year comparative predecessor evidence is unresolved.");
    }

    const actualRolledFromIds = Array.from(new Set(reportingLoans.map((l) => l.rolledFromId).filter((id): id is string => !!id)));
    const comparative = priorFile?.fiscalYearEnd && priorSummary ? {
      summary: priorSummary,
      fiscalYearEnd: priorFile.fiscalYearEnd,
      sourceFileId: priorFile.id,
      rolledFromLoanIds: actualRolledFromIds,
    } : null;

    try {
      return buildDisclosureModel({
        clientName: client.name,
        fileName: file.name,
        fiscalYearEnd: file.fiscalYearEnd,
        rolledFromFileId: file.rolledFromId,
        agreements: reportingLoans as any,
        summary,
        masters: masters ?? [],
        comparative,
        reportingTransitionsReady,
      });
    } catch (e) {
      if (e instanceof DisclosureEvidenceError) return e;
      return null;
    }
  }, [
    file,
    client,
    summary,
    masters,
    priorFile,
    priorFileId,
    priorFileError,
    priorLoansError,
    priorPredecessorsGraphError,
    priorReportingTransitionsReady,
    priorSummary,
    reportingLoans,
    reportingTransitionsError,
    reportingTransitionsReady,
  ]);

  const diagnostics = useMemo(() => {
    if (!loans || !file?.fiscalYearEnd) return null;
    const loansWithHistory = loans.map(loan => ({
      ...loan,
      fvDecisionHistory: fvDecisionHistoryByLoanId.get(loan.id)
    }));
    return runFileDiagnostics(
      { id: file.id, clientId: file.clientId, fiscalYearEnd: file.fiscalYearEnd, trivialThreshold: file.trivialThreshold, materiality: file.materiality, dismissedFindings: file.dismissedFindings },
      loansWithHistory,
    );
  }, [loans, file, fvDecisionHistoryByLoanId]);

  const setFileDismissed = (findingId: string, dismiss: boolean) => {
    if (!canWrite) return;
    if (!file) return;
    const current = file.dismissedFindings ?? [];
    const next = dismiss ? Array.from(new Set([...current, findingId])) : current.filter((id) => id !== findingId);
    updateFile.mutate({ id: fileId, data: { dismissedFindings: next } });
  };

  const setLoanDismissed = (loanId: string, findingId: string, dismiss: boolean) => {
    if (!canWrite) return;
    const loan = loans?.find((l) => l.id === loanId);
    if (!loan) return;
    const current = loan.dismissedFindings ?? [];
    const next = dismiss ? Array.from(new Set([...current, findingId])) : current.filter((id) => id !== findingId);
    updateLoan.mutate({ id: loanId, data: { dismissedFindings: next } });
  };

  const fileStats = useMemo(() => {
    if (!loans || !file?.fiscalYearEnd) return null;
    const fye = parseISO(file.fiscalYearEnd);
    const windowEnd = addYears(fye, 1);
    const isOperating = (l: (typeof loans)[number]) =>
      isOperatingLeaseLoan(l);
    const debtItems = loans.filter((l) => !isOperating(l));
    const fvFlagged = loans.filter((l) => l.fvDecision != null).length;
    const maturingSoon = debtItems.filter((l) => {
      if (!l.startDate) return false;
      const maturity = reportingMaturity(l);
      if (isNaN(maturity.getTime())) return false;
      // Maturing within the 12 months following the fiscal year end.
      return isAfter(maturity, fye) && !isAfter(maturity, windowEnd);
    }).length;
    return { fvFlagged, maturingSoon, debtCount: debtItems.length };
  }, [loans, file]);


  return (
    <div className="min-h-screen bg-background">
      {loans?.some(loan => loan.leaseEndingTerms && (loan.leaseEndingTerms.status !== "reviewed" || leaseScheduleSupportIssue(loan))) && <div role="alert" className="border border-amber-400 bg-amber-50 text-amber-950 p-4">This Year-End File contains draft or unsupported lease ending terms. These leases are excluded from totals; totals are incomplete until review. Resolve the ending evidence and calendar before exporting.</div>}
      <PageHeader
        backHref={`/client/${clientId}`}
        breadcrumb={
          <>
            <Link href="/" className="hover:text-foreground transition-colors font-semibold cursor-pointer">Clients</Link>
            <span className="text-border">/</span>
            <Link href={`/client/${clientId}`} className="hover:text-foreground transition-colors cursor-pointer">Year-End Files</Link>
          </>
        }
        title={client?.name ?? "Client"}
        subtitle={yearEndFileSubtitle(file?.fiscalYearEnd, file?.name)}
        actionLayout="toolbar"
        toolbarMeta={
          <>
            {file?.trivialThreshold != null && (
              <span className="whitespace-nowrap">
                Trivial: ${Number(file.trivialThreshold).toLocaleString()}
              </span>
            )}
            {file?.materiality != null && (
              <span className="whitespace-nowrap">
                Materiality: ${Number(file.materiality).toLocaleString()}
              </span>
            )}
          </>
        }
        actions={
          <div className="flex flex-wrap items-center justify-start gap-2">
            <Link href={`/client/${clientId}/file/${fileId}/reconciliation`} data-testid="link-reconciliation" className="inline-flex h-9 items-center gap-2 rounded-md border border-input bg-background px-3 text-sm font-medium hover:bg-accent">
              <Layers className="h-4 w-4" aria-hidden="true" />
              Lead Sheet Reconciliation
            </Link>
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="gap-2" disabled={!loans || loans.length === 0 || !reportingTransitionsReady || loans.some(loan => loan.leaseEndingTerms && (loan.leaseEndingTerms.status !== "reviewed" || leaseScheduleSupportIssue(loan)))}>
                      <TableIcon className="h-4 w-4" />
                      Consolidated Lead Sheet
                      <ChevronDown className="h-3.5 w-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>Export the debt &amp; lease lead sheet (summary of all loans/leases)</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onClick={() => {
                    if (!file || !loans || loans.length === 0) return;
                    exportFileLeadSheetXlsx({
                      clientName: client?.name ?? "Client",
                      fiscalYearEnd: file.fiscalYearEnd,
                      loans: reportingLoans,
                      masters,
                    }).catch(notifyExcelError);
                  }}
                >
                  <FileSpreadsheet className="h-4 w-4 mr-2" />
                  Excel (.xlsx)
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    if (!file || !loans || loans.length === 0) return;
                    exportFileLeadSheetPdf({
                      clientName: client?.name ?? "Client",
                      fiscalYearEnd: file.fiscalYearEnd,
                      loans: reportingLoans,
                      masters,
                    });
                  }}
                >
                  <FileText className="h-4 w-4 mr-2" />
                  PDF
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="gap-2" disabled={!loans || (loans.length === 0 && !priorLoans?.length) || !reportingTransitionsReady || loans.some(loan => loan.leaseEndingTerms && (loan.leaseEndingTerms.status !== "reviewed" || leaseScheduleSupportIssue(loan)))}>
                      <FileSpreadsheet className="h-4 w-4" />
                      Supporting Workpapers
                      <ChevronDown className="h-3.5 w-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>Export supporting loan-level workpapers (lead sheet + all loans/leases)</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onClick={async () => {
                    if (!file || !loans) return;
                    try {
                    const reconciliation = await reconciliationForExport(fileId, loans, file.fiscalYearEnd);
                    exportFileWorkpapersXlsx({
                      reconciliation,
                      clientName: client?.name ?? "Client",
                      fiscalYearEnd: file.fiscalYearEnd,
                       loans: reportingLoans,
                      masters,
                      priorYearRequired: !!priorFileId,
                      priorYear: priorFile && priorLoans && priorReportingTransitionsReady && !priorLoansError
                        ? { fiscalYearEnd: priorFile.fiscalYearEnd, loans: hydratedPriorLoans }
                        : undefined,
                    }).catch(notifyExcelError);
                    } catch (e) { notifyExcelError(e); }
                  }}
                >
                  <FileSpreadsheet className="h-4 w-4 mr-2" />
                  Excel (.xlsx)
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={async () => {
                    if (!file || !loans || loans.length === 0) return;
                    try {
                    const reconciliation = await reconciliationForExport(fileId, loans, file.fiscalYearEnd);
                    exportFileWorkpapersPdf({
                      reconciliation,
                      clientName: client?.name ?? "Client",
                      fiscalYearEnd: file.fiscalYearEnd,
                       loans: reportingLoans,
                      masters,
                      priorYearRequired: !!priorFileId,
                      priorYear: priorFile && priorLoans && priorReportingTransitionsReady && !priorLoansError
                        ? { fiscalYearEnd: priorFile.fiscalYearEnd, loans: hydratedPriorLoans }
                        : undefined,
                    });
                    } catch (e) { toast({ title: "Workpaper export failed", description: getErrorMessage(e), variant: "destructive" }); }
                  }}
                >
                  <FileText className="h-4 w-4 mr-2" />
                  PDF
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-2"
                  disabled={!disclosureModel || disclosureModel instanceof DisclosureEvidenceError}
                  onClick={async () => {
                    if (disclosureModel && !(disclosureModel instanceof DisclosureEvidenceError)) {
                      await downloadPresentationDisclosureDocx(disclosureModel);
                    }
                  }}
                >
                  <FileText className="h-4 w-4" />
                  Word Disclosure
                </Button>
              </TooltipTrigger>
              <TooltipContent>Export the consolidated presentation and note disclosure as Word</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-2"
                  disabled={!disclosureModel || disclosureModel instanceof DisclosureEvidenceError}
                  onClick={() => {
                    if (disclosureModel && !(disclosureModel instanceof DisclosureEvidenceError)) {
                      downloadPresentationDisclosurePdf(disclosureModel);
                    }
                  }}
                >
                  <FileText className="h-4 w-4" />
                  PDF Disclosure
                </Button>
              </TooltipTrigger>
              <TooltipContent>Export the consolidated presentation and note disclosure as PDF</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-2"
                  onClick={() => {
                    if (!file) return;
                    setEditFileName(file.name);
                    setEditFileYearEnd(file.fiscalYearEnd.split("T")[0]);
                    setEditTrivialThreshold(file.trivialThreshold ?? undefined);
                    setEditMateriality(file.materiality ?? undefined);
                    setEditOpen(true);
                  }}
                >
                  <Pencil className="h-4 w-4" />
                  Edit
                </Button>
              </TooltipTrigger>
              <TooltipContent>Edit fiscal year end, reference name, and thresholds</TooltipContent>
            </Tooltip>
          </div>
        }
      />
      <div className="max-w-6xl mx-auto p-4 md:p-8 space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-700">
        <main className="space-y-6">

          {summary && fileStats && (
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
              <Card>
                <CardContent className="p-4 flex items-start gap-3">
                  <div className="h-9 w-9 rounded-lg bg-muted border flex items-center justify-center flex-shrink-0">
                    <Landmark className="h-4 w-4 text-primary" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">Total Debt Outstanding</p>
                    <p className="text-lg font-bold tracking-tight">{formatCurrency(summary.totalDebt)}</p>
                    <p className="text-xs text-muted-foreground">
                      {fileStats.debtCount} loan{fileStats.debtCount === 1 ? "" : "s"} &amp; capital lease{fileStats.debtCount === 1 ? "" : "s"}
                    </p>
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-4 flex items-start gap-3">
                  <div className="h-9 w-9 rounded-lg bg-muted border flex items-center justify-center flex-shrink-0">
                    <Calendar className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">Current Portion</p>
                    <p className="text-lg font-bold tracking-tight">{formatCurrency(summary.totalCurrent)}</p>
                    <p className="text-xs text-muted-foreground">due within 12 months</p>
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-4 flex items-start gap-3">
                  <div className="h-9 w-9 rounded-lg bg-muted border flex items-center justify-center flex-shrink-0">
                    <Wallet className="h-4 w-4 text-primary" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">Long-Term Portion</p>
                    <p className="text-lg font-bold tracking-tight">{formatCurrency(summary.totalLongTerm)}</p>
                    <p className="text-xs text-muted-foreground">beyond 12 months</p>
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-4 flex items-start gap-3">
                  <div className="h-9 w-9 rounded-lg bg-muted border flex items-center justify-center flex-shrink-0">
                    <Receipt className="h-4 w-4 text-primary" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">Operating Lease Commitments</p>
                    <p className="text-lg font-bold tracking-tight">{formatCurrency(summary.operatingLeaseTotalCommitment)}</p>
                    <p className="text-xs text-muted-foreground">
                      {formatCurrency(summary.operatingLeaseMonthlyTotal)}/mo · {summary.operatingLeaseCount} lease{summary.operatingLeaseCount === 1 ? "" : "s"}
                    </p>
                  </div>
                </CardContent>
              </Card>
              <Card
                className={
                  fileStats.fvFlagged + fileStats.maturingSoon > 0
                    ? "bg-rose-50/50 dark:bg-rose-950/20 border-rose-100 dark:border-rose-900/40"
                    : "bg-muted/40"
                }
              >
                <CardContent className="p-4 flex items-start gap-3">
                  <div
                    className={`h-9 w-9 rounded-lg flex items-center justify-center flex-shrink-0 ${
                      fileStats.fvFlagged + fileStats.maturingSoon > 0
                        ? "bg-rose-100 dark:bg-rose-900/40"
                        : "bg-muted"
                    }`}
                  >
                    {fileStats.fvFlagged + fileStats.maturingSoon > 0 ? (
                      <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">Needs Attention</p>
                    <p className="text-lg font-bold tracking-tight">
                      {fileStats.fvFlagged + fileStats.maturingSoon === 0
                        ? "All clear"
                        : fileStats.fvFlagged + fileStats.maturingSoon}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {fileStats.fvFlagged + fileStats.maturingSoon === 0
                        ? "no flags or upcoming maturities"
                        : [
                            fileStats.fvFlagged > 0 ? `${fileStats.fvFlagged} FV flag${fileStats.fvFlagged === 1 ? "" : "s"}` : null,
                            fileStats.maturingSoon > 0 ? `${fileStats.maturingSoon} maturing ≤ 1 yr` : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                    </p>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}

          <Tabs value={loanTab} onValueChange={setLoanTab} className="min-w-0 max-w-full overflow-hidden">
            <div className="w-full min-w-0 max-w-full overflow-x-auto pb-1">
            <TabsList className="gap-1 p-1 bg-muted/60">
              <Tooltip>
                <TooltipTrigger asChild>
                  <TabsTrigger value="loans">Loans & Leases</TabsTrigger>
                </TooltipTrigger>
                <TooltipContent>View and manage all loans and leases in this file</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <TabsTrigger value="summary">Summary Tables</TabsTrigger>
                </TooltipTrigger>
                <TooltipContent>Combined debt continuity and payment summary tables</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <TabsTrigger value="presentation">Presentation &amp; Disclosure</TabsTrigger>
                </TooltipTrigger>
                <TooltipContent>Financial statement presentation and note disclosure items</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <TabsTrigger value="review" className="gap-1.5">
                    Review
                    {diagnostics && diagnostics.totals.errors + diagnostics.totals.warnings > 0 && (
                      <span className={`inline-flex items-center justify-center rounded-full px-1.5 min-w-[18px] h-[18px] text-[10px] font-bold ${diagnostics.totals.errors > 0 ? "bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-300" : "bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300"}`}>
                        {diagnostics.totals.errors + diagnostics.totals.warnings}
                      </span>
                    )}
                  </TabsTrigger>
                </TooltipTrigger>
                <TooltipContent>Diagnostic checklist of missing or incomplete information</TooltipContent>
              </Tooltip>
            </TabsList>
            </div>

            <TabsContent value="review" className="space-y-6">
              {diagnostics && file && (
                <>
                  <div className="flex items-center justify-between flex-wrap gap-3">
                    <div className="flex items-center gap-3">
                      <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center">
                        <ShieldCheck className="h-5 w-5 text-primary" />
                      </div>
                      <div>
                        <h2 className="text-xl font-bold tracking-tight">File Review</h2>
                        <p className="text-sm text-muted-foreground">
                          Automatic check for missing or incomplete information across this year-end file
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 text-sm">
                      {diagnostics.totals.errors > 0 && (
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/50 px-2.5 py-1 font-medium text-red-700 dark:text-red-300">
                          <XCircle className="h-3.5 w-3.5" /> {diagnostics.totals.errors} missing
                        </span>
                      )}
                      {diagnostics.totals.warnings > 0 && (
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/50 px-2.5 py-1 font-medium text-amber-700 dark:text-amber-300">
                          <AlertTriangle className="h-3.5 w-3.5" /> {diagnostics.totals.warnings} incomplete
                        </span>
                      )}
                      {diagnostics.totals.errors === 0 && diagnostics.totals.warnings === 0 && (
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/50 px-2.5 py-1 font-medium text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Nothing outstanding
                        </span>
                      )}
                    </div>
                  </div>

                  <Card>
                    <CardHeader className="pb-3 flex flex-row items-center justify-between space-y-0">
                      <div>
                        <CardTitle className="text-base">File Settings</CardTitle>
                        <CardDescription>Thresholds and setup for this year-end file</CardDescription>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-2"
                        onClick={() => {
                          if (!file) return;
                          setEditFileName(file.name);
                          setEditFileYearEnd(file.fiscalYearEnd.split("T")[0]);
                          setEditTrivialThreshold(file.trivialThreshold ?? undefined);
                          setEditMateriality(file.materiality ?? undefined);
                          setEditOpen(true);
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Edit File
                      </Button>
                    </CardHeader>
                    <CardContent>
                      <FindingsList
                        findings={diagnostics.fileFindings}
                        dismissed={diagnostics.fileDismissed}
                        onDismiss={canWrite ? (id) => setFileDismissed(id, true) : undefined}
                        onRestore={canWrite ? (id) => setFileDismissed(id, false) : undefined}
                      />
                    </CardContent>
                  </Card>

                  {diagnostics.loans.map((ld) => {
                    const loan = loans?.find((l) => l.id === ld.loanId);
                    return (
                      <Card key={ld.loanId}>
                        <CardHeader className="pb-3 flex flex-row items-center justify-between space-y-0">
                          <div>
                            <CardTitle className="text-base flex items-center gap-2">
                              {ld.loanName}
                              <span className="text-xs font-normal text-muted-foreground">{ld.kindLabel}</span>
                            </CardTitle>
                            <CardDescription>
                              {ld.findings.length === 0
                                ? ld.dismissed.length > 0
                                  ? "Complete (some checks dismissed)"
                                  : "Complete"
                                : `${ld.findings.length} item${ld.findings.length === 1 ? "" : "s"} to review`}
                            </CardDescription>
                          </div>
                          <div className="flex items-center gap-2">
                            {loan && (
                              <Button variant="outline" size="sm" className="gap-2" onClick={() => openEditLoan(loan)}>
                                <Pencil className="h-3.5 w-3.5" />
                                Edit
                              </Button>
                            )}
                            <Link href={`/client/${clientId}/file/${fileId}/loan/${ld.loanId}`}>
                              <Button variant="ghost" size="sm" className="gap-2">
                                View
                                <ArrowLeft className="h-3.5 w-3.5 rotate-180" />
                              </Button>
                            </Link>
                          </div>
                        </CardHeader>
                        <CardContent>
                          <FindingsList
                            findings={ld.findings}
                            dismissed={ld.dismissed}
                            onDismiss={canWrite ? (id) => setLoanDismissed(ld.loanId, id, true) : undefined}
                            onRestore={canWrite ? (id) => setLoanDismissed(ld.loanId, id, false) : undefined}
                          />
                        </CardContent>
                      </Card>
                    );
                  })}
                </>
              )}
            </TabsContent>

            <TabsContent value="loans" className="space-y-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center">
                    <Landmark className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <h2 className="text-2xl font-display font-semibold">Loans & Leases</h2>
                    {loans && (
                      <div className="flex items-center gap-2 mt-1">
                        {(() => {
                          const op = loans.filter((l) => isOperatingLeaseLoan(l)).length;
                          const cap = loans.filter((l) => l.isCapitalLease).length;
                          const ln = loans.length - op - cap;
                          return (
                            <>
                              {ln > 0 && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-muted text-muted-foreground px-2.5 py-0.5 text-xs font-semibold">
                                  <span className="w-1.5 h-1.5 rounded-full bg-primary"></span>
                                  {ln} Loan{ln !== 1 ? "s" : ""}
                                </span>
                              )}
                              {cap > 0 && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-muted text-muted-foreground px-2.5 py-0.5 text-xs font-semibold">
                                  <span className="w-1.5 h-1.5 rounded-full bg-primary"></span>
                                  {cap} Capital
                                </span>
                              )}
                              {op > 0 && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-muted text-muted-foreground px-2.5 py-0.5 text-xs font-semibold">
                                  <span className="w-1.5 h-1.5 rounded-full bg-primary"></span>
                                  {op} Operating
                                </span>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex gap-2 items-center">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button className="gap-2 shadow-sm hover:shadow-md transition-shadow">
                        <Plus className="h-4 w-4" />
                        Add Loan or Lease
                        <ChevronDown className="h-4 w-4 opacity-70" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-72">
                      <DropdownMenuItem
                        className="cursor-pointer items-start gap-3 py-2.5"
                        onClick={() => setImportOpen(true)}
                      >
                        <FileUp className="h-4 w-4 mt-0.5 text-primary shrink-0" />
                        <div className="space-y-0.5">
                          <p className="text-sm font-medium">Import from PDF</p>
                          <p className="text-xs text-muted-foreground">AI reads the agreement — works for loans and leases</p>
                        </div>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="cursor-pointer items-start gap-3 py-2.5"
                        onClick={() => {
                          setEditingLoanId(null);
                          setForm(makeBlankLoanForm());
                          setModification({ predecessorAgreementId: null, modificationEffectiveDate: null, modificationAssessment: null, valid: true });
                          setFormMasterId(null);
                          setPendingSourceDoc(null);
                          setConfirmedImportedEvents([]);
                          setCreateOpen(true);
                        }}
                      >
                        <Landmark className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                        <div className="space-y-0.5">
                          <p className="text-sm font-medium">Add Loan</p>
                          <p className="text-xs text-muted-foreground">Enter loan terms directly</p>
                        </div>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="cursor-pointer items-start gap-3 py-2.5"
                        onClick={openCreateMaster}
                      >
                        <Layers className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                        <div className="space-y-0.5">
                          <p className="text-sm font-medium">Add Master Agreement</p>
                          <p className="text-xs text-muted-foreground">Base terms shared by multiple facilities from one lender</p>
                        </div>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="cursor-pointer items-start gap-3 py-2.5"
                        onClick={() => {
                          setImportedAnswers(undefined);
                          setImportedLeaseMeta(null);
                          setImportedNotes(null);
                          setImportedEstimates(null);
                          setPendingSourceDoc(null);
                          setAssessmentOpen(true);
                        }}
                      >
                        <Receipt className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                        <div className="space-y-0.5">
                          <p className="text-sm font-medium">Add Lease</p>
                          <p className="text-xs text-muted-foreground">Guided capital vs. operating classification (ASPE 3065)</p>
                        </div>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="gap-2 text-muted-foreground hover:text-foreground"
                        onClick={() => {
                          if (file?.fiscalYearEnd) {
                            const nextYear = addYears(parseISO(file.fiscalYearEnd), 1);
                            setNewYearEnd(format(nextYear, "yyyy-MM-dd"));
                            setRfName(`${client?.name ?? "Client"} — ${format(nextYear, "yyyy")}`);
                            setRfTrivialThreshold(file.trivialThreshold?.toString() ?? "");
                            setRfMateriality(file.materiality?.toString() ?? "");
                          }
                          setRollForwardOpen(true);
                        }}
                      >
                        <CalendarPlus className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Roll forward to next fiscal year</TooltipContent>
                  </Tooltip>
                </div>
              </div>

              <LoanListLoadState loading={loansLoading} failed={loansError} refreshing={loansFetching}
                hasData={loans !== undefined} onRetry={() => { void refetchLoans(); }} />

              {!loansLoading && !loansError && loans && loans.length === 0 && (
                <Card className="border-dashed border-2 border-muted bg-muted/30">
                  <CardContent className="py-8 text-center space-y-3">
                    <div className="h-12 w-12 rounded-xl bg-muted flex items-center justify-center mx-auto">
                      <Calculator className="h-6 w-6 text-muted-foreground" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-base font-medium">No loans yet</p>
                      <p className="text-sm text-muted-foreground">
                        Add a loan to this year-end file.
                      </p>
                    </div>
                    {canWrite && (
                    <div className="flex gap-2 justify-center">
                      <Button
                        onClick={() => {
                          setEditingLoanId(null);
                          setForm(makeBlankLoanForm());
                          setModification({ predecessorAgreementId: null, modificationEffectiveDate: null, modificationAssessment: null, valid: true });
                          setFormMasterId(null);
                          setPendingSourceDoc(null);
                          setCreateOpen(true);
                        }}
                      >
                        <Plus className="h-4 w-4 mr-2" />
                        Add Loan
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => {
                          setForm({
                            ...makeBlankLoanForm(),
                            isCapitalLease: true,
                            collateralType: "equipment",
                          });
                          setEditingLoanId(null);
                          setImportedAnswers(undefined);
                          setImportedLeaseMeta(null);
                          setImportedNotes(null);
                          setImportedEstimates(null);
                          setPendingSourceDoc(null);
                          setAssessmentOpen(true);
                        }}
                      >
                        <Plus className="h-4 w-4 mr-2" />
                        Add Lease
                      </Button>
                    </div>
                    )}
                  </CardContent>
                </Card>
              )}

              {loans && loans.length > 0 && (
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="relative">
                    <Search className="h-4 w-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={loanSearch}
                      onChange={(e) => setLoanSearch(e.target.value)}
                      placeholder="Search loans & leases..."
                      className="h-9 w-[220px] md:w-[280px] pl-8 text-sm"
                    />
                  </div>
                  {maturedCount > 0 && (
                    <div className="inline-flex items-center rounded-lg bg-muted p-1 text-xs font-medium">
                      <button
                        type="button"
                        aria-pressed={!showMatured}
                        onClick={() => setShowMatured(false)}
                        className={`inline-flex items-center justify-center rounded-md px-2.5 py-1.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${!showMatured ? "bg-background text-foreground shadow" : "text-muted-foreground hover:text-foreground"}`}
                      >
                        Active ({(loans?.length ?? 0) - maturedCount})
                      </button>
                      <button
                        type="button"
                        aria-pressed={showMatured}
                        onClick={() => setShowMatured(true)}
                        className={`inline-flex items-center justify-center rounded-md px-2.5 py-1.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${showMatured ? "bg-background text-foreground shadow" : "text-muted-foreground hover:text-foreground"}`}
                      >
                        All ({loans?.length ?? 0})
                      </button>
                    </div>
                  )}
                  <div className="ml-auto flex items-center gap-2">
                    <Select value={loanSort} onValueChange={setLoanSort}>
                      <SelectTrigger className="h-9 w-[190px] text-xs">
                        <SelectValue placeholder="Sort" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="default">Default order</SelectItem>
                        <SelectItem value="name-asc">Name (A to Z)</SelectItem>
                        <SelectItem value="name-desc">Name (Z to A)</SelectItem>
                        <SelectItem value="outstanding-desc">Outstanding (high to low)</SelectItem>
                        <SelectItem value="outstanding-asc">Outstanding (low to high)</SelectItem>
                        <SelectItem value="maturity-asc">Maturity (earliest first)</SelectItem>
                        <SelectItem value="maturity-desc">Maturity (latest first)</SelectItem>
                      </SelectContent>
                    </Select>
                    <div className="inline-flex items-center rounded-lg bg-muted p-1">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            aria-label="Card view"
                            aria-pressed={loanView === "cards"}
                            onClick={() => setLoanView("cards")}
                            className={`inline-flex items-center justify-center rounded-md px-2.5 py-1.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${loanView === "cards" ? "bg-background text-foreground shadow" : "text-muted-foreground hover:text-foreground"}`}
                          >
                            <LayoutGrid className="h-4 w-4" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>Card view</TooltipContent>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            aria-label="Table view"
                            aria-pressed={loanView === "table"}
                            onClick={() => setLoanView("table")}
                            className={`inline-flex items-center justify-center rounded-md px-2.5 py-1.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${loanView === "table" ? "bg-background text-foreground shadow" : "text-muted-foreground hover:text-foreground"}`}
                          >
                            <TableIcon className="h-4 w-4" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>Table view</TooltipContent>
                      </Tooltip>
                    </div>
                  </div>
                </div>
              )}

              {(() => {
                const searchQ = loanSearch.trim().toLowerCase();
                const matchesSearch = (l: any) =>
                  !searchQ ||
                  (l.name ?? "").toLowerCase().includes(searchQ) ||
                  (l.lender ?? "").toLowerCase().includes(searchQ) ||
                  (l.description ?? "").toLowerCase().includes(searchQ);
                const visibleLoans = (showMatured ? loans ?? [] : (loans ?? []).filter((l) => !isMaturedLoan(l))).filter(matchesSearch);

                const outstandingOf = (loan: any): number => {
                  const isOperating = isOperatingLeaseLoan(loan);
                  if (isOperating) return 0;
                  const result = calculateBookedSchedule(withPredecessor(loan) as any);
                  const reportYearEnd = parseISO(loan.fiscalYearEnd ?? file?.fiscalYearEnd ?? format(new Date(), "yyyy-MM-dd"));
                  return result.schedule.filter((row) => !isAfter(row.date, reportYearEnd)).slice(-1)[0]?.balance ?? (Number(loan.principal) - Number(loan.downPayment ?? 0));
                };
                const maturityOf = (loan: any): number => {
                  if (!loan.startDate) return Number.MAX_SAFE_INTEGER;
                  const maturity = reportingMaturity(loan);
                  return isNaN(maturity.getTime()) ? Number.MAX_SAFE_INTEGER : maturity.getTime();
                };
                const sortItems = (items: any[]): any[] => {
                  if (loanSort === "default") return items;
                  const sorted = [...items];
                  switch (loanSort) {
                    case "name-asc": sorted.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })); break;
                    case "name-desc": sorted.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: "base" })); break;
                    case "outstanding-desc": sorted.sort((a, b) => outstandingOf(b) - outstandingOf(a)); break;
                    case "outstanding-asc": sorted.sort((a, b) => outstandingOf(a) - outstandingOf(b)); break;
                    case "maturity-asc": sorted.sort((a, b) => maturityOf(a) - maturityOf(b)); break;
                    case "maturity-desc": sorted.sort((a, b) => maturityOf(b) - maturityOf(a)); break;
                  }
                  return sorted;
                };

                const allRegularLoans = visibleLoans.filter((l) => {
                  const isOperating = isOperatingLeaseLoan(l);
                  return !l.isCapitalLease && !isOperating;
                });
                // Facilities group under their master agreement; standalone loans
                // continue to render exactly as before.
                const masterList = masters ?? [];
                const masterById = new Map(masterList.map((m) => [m.id, m]));
                const facilitiesByMaster = new Map<string, any[]>();
                for (const l of allRegularLoans) {
                  const mid = l.masterAgreementId;
                  if (mid && masterById.has(mid)) {
                    const list = facilitiesByMaster.get(mid) ?? [];
                    list.push(l);
                    facilitiesByMaster.set(mid, list);
                  }
                }
                const regularLoans = sortItems(allRegularLoans.filter((l) => !(l.masterAgreementId && masterById.has(l.masterAgreementId))));
                const capitalLeases = sortItems(visibleLoans.filter((l) => l.isCapitalLease));
                const operatingLeases = sortItems(visibleLoans.filter((l) => isOperatingLeaseLoan(l)));

                const renderCard = (loan: any) => {
                  const isOperatingLease = isOperatingLeaseLoan(loan);
                  const cardBorderClass = loan.isCapitalLease ? "card-capital-lease" : isOperatingLease ? "card-operating-lease" : "card-loan";
                  return (
                  <Card key={loan.id} className={`group rounded-2xl overflow-hidden hover:shadow-xl hover:shadow-gray-200/50 hover:border-primary/30 transition-all duration-300 shadow-sm flex flex-col p-0 gap-0 ${cardBorderClass}`}>
                    <CardHeader className="p-6 pb-0">
                      <div className="flex items-start justify-between">
                        <div>
                          <CardTitle className="text-lg font-display leading-tight">{loan.name}</CardTitle>
                          <CardDescription className="mt-1">
                            {(() => {
                              if (loan.isCapitalLease) return `Capital Lease — ${formatCurrency(Number(loan.principal))}`;
                              if (isOperatingLease) return `Operating Lease — ${formatCurrency(Number(loan.monthlyPayment ?? 0))}/mo`;
                              return `Loan — ${formatCurrency(Number(loan.principal))}`;
                            })()}
                          </CardDescription>
                          {(() => {
                            const statusBadges = renderStatusBadges(loan);
                            if (!loan.fvDecision && statusBadges.length === 0) return null;
                            return (
                            <div className="mt-1.5 flex flex-wrap items-center gap-1">
                              {usesFairValue(loan) && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded">FV Rate Applied</span>
                              )}
                              {loan.fvDecision === "trivial" && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">FV Trivial</span>
                              )}
                              {loan.fvDecision === "immaterial" && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-700 bg-slate-200 px-1.5 py-0.5 rounded">FV Immaterial (UA MIS)</span>
                              )}
                              {statusBadges}
                            </div>
                            );
                          })()}
                        </div>
                        {canWrite && (
                        <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-muted-foreground hover:text-primary"
                                aria-label={`Edit ${loan.name}`}
                                onClick={() => openEditLoan(loan)}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Edit loan details</TooltipContent>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-muted-foreground hover:text-destructive"
                            aria-label={`Delete ${loan.name}`}
                            onClick={() => {
                              setDeleteTarget(loan.id);
                              setDeleteOpen(true);
                            }}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Delete loan</TooltipContent>
                      </Tooltip>
                    </div>
                        )}
                  </div>
                </CardHeader>
                <CardContent className="p-6 pt-4 pb-5 flex-1">
                      {(() => {
                        if (loan.leaseEndingTerms && (loan.leaseEndingTerms.status !== "reviewed" || leaseScheduleSupportIssue(loan))) {
                          return <LeaseCalculationAvailability unavailable />;
                        }
                        if (isOperatingLease) {
                          return <OperatingLeaseCardTerms loan={loan} />;
                        }
                        // Loan or capital lease — compute the booked schedule. When
                        // fair value is adopted the contractual payment is held fixed.
                        const effectiveRate = effectiveLoanRate(loan);
                        const result = calculateBookedSchedule(withPredecessor(loan) as any);
                        if (result.evidenceMetadata?.accountingUnavailable === true) {
                          return <LeaseCalculationAvailability unavailable />;
                        }
                        const reportYearEnd = parseISO(loan.fiscalYearEnd ?? file?.fiscalYearEnd ?? format(new Date(), "yyyy-MM-dd"));
                        const balanceAtYearEnd = result.schedule.filter((row) => !isAfter(row.date, reportYearEnd)).slice(-1)[0]?.balance ?? (Number(loan.principal) - Number(loan.downPayment ?? 0));
                        const scheduledCurrent = currentDebtPortion(result.schedule, reportYearEnd, balanceAtYearEnd);
                        const scheduledLongTerm = Math.max(0, balanceAtYearEnd - scheduledCurrent);
                        const hasViolation = !!loan.covenantViolation;
                        const currentPortion = hasViolation ? balanceAtYearEnd : scheduledCurrent;
                        const longTermPortion = hasViolation ? 0 : scheduledLongTerm;
                        const regularPayment = result.schedule.find((row) => row.principal > 0 && !row.isInterestOnly)?.payment ?? result.monthlyPayment;
                        const termLabel = loan.termMonths ? `${loan.termMonths} months` : `${loan.termYears} yrs`;
                        return (
                          <div className="text-sm space-y-1">
                            <div className="flex justify-between"><span className="text-muted-foreground">Original</span><span className="font-medium">{formatCurrency(Number(loan.principal))}</span></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Outstanding</span><span className="font-medium">{formatCurrency(balanceAtYearEnd)}</span></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Current</span><span className="font-medium">{formatCurrency(currentPortion)}</span></div>
                            {hasViolation && (
                              <>
                                <div className="flex justify-between pl-3"><span className="text-muted-foreground text-xs">Scheduled ≤ 1 yr</span><span className="text-xs">{formatCurrency(scheduledCurrent)}</span></div>
                                <div className="flex justify-between pl-3"><span className="text-muted-foreground text-xs">Scheduled &gt; 1 yr (callable)</span><span className="text-xs">{formatCurrency(scheduledLongTerm)}</span></div>
                              </>
                            )}
                            <div className="flex justify-between"><span className="text-muted-foreground">Long Term</span><span className="font-medium">{formatCurrency(longTermPortion)}</span></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Rate</span><span className="font-medium">{effectiveRate.toFixed(2)}% {usesFairValue(loan) && <span className="text-[10px] text-amber-600 font-semibold ml-1">(FV)</span>}</span></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Term</span><span className="font-medium">{termLabel}</span></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Payment</span><span className="font-medium">{formatCurrency(regularPayment)}</span></div>
                          </div>
                        );
                      })()}
                    </CardContent>
                    <Link href={`/client/${clientId}/file/${fileId}/loan/${loan.id}`} className="cursor-pointer block px-6 py-4 bg-muted/30 border-t flex items-center justify-between group-hover:bg-primary/5 transition-colors">
                      <div className="flex items-center gap-2">
                        <Calculator className="w-4 h-4 text-muted-foreground group-hover:text-primary transition-colors" />
                        <span className="text-sm font-semibold">View Schedule</span>
                      </div>
                      <span className="w-8 h-8 rounded-full bg-background border flex items-center justify-center text-muted-foreground group-hover:bg-primary group-hover:border-primary group-hover:text-primary-foreground transition-all shadow-sm">
                        <ArrowRight className="w-4 h-4" />
                      </span>
                    </Link>
                  </Card>
                  );
                };

                const getDebtMetrics = (loan: any) => {
                  const effectiveRate = effectiveLoanRate(loan);
                  const result = calculateBookedSchedule(withPredecessor(loan) as any);
                  const reportYearEnd = parseISO(loan.fiscalYearEnd ?? file?.fiscalYearEnd ?? format(new Date(), "yyyy-MM-dd"));
                  const balanceAtYearEnd = result.schedule.filter((row) => !isAfter(row.date, reportYearEnd)).slice(-1)[0]?.balance ?? (Number(loan.principal) - Number(loan.downPayment ?? 0));
                  const currentPortion = currentDebtPortion(result.schedule, reportYearEnd, balanceAtYearEnd);
                  const scheduledLongTerm = Math.max(0, balanceAtYearEnd - currentPortion);
                  const hasViolation = !!loan.covenantViolation;
                  const regularPayment = result.schedule.find((row) => row.principal > 0 && !row.isInterestOnly)?.payment ?? result.monthlyPayment;
                  const termLabel = loan.termMonths ? `${loan.termMonths} months` : `${loan.termYears} yrs`;
                  return {
                    effectiveRate,
                    balanceAtYearEnd,
                    currentPortion: hasViolation ? balanceAtYearEnd : currentPortion,
                    longTermPortion: hasViolation ? 0 : scheduledLongTerm,
                    regularPayment,
                    termLabel,
                  };
                };

                const rowActions = (loan: any) => (
                  <div className="flex items-center justify-end gap-1">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Link href={`/client/${clientId}/file/${fileId}/loan/${loan.id}`}>
                          <Button aria-label={`View schedule for ${loan.name}`} variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-primary">
                            <Calculator className="h-4 w-4" />
                          </Button>
                        </Link>
                      </TooltipTrigger>
                      <TooltipContent>View schedule</TooltipContent>
                    </Tooltip>
                    {canWrite && (
                      <>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button aria-label={`Edit ${loan.name}`} variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-primary" onClick={() => openEditLoan(loan)}>
                              <Pencil className="h-4 w-4" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>Edit loan details</TooltipContent>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-muted-foreground hover:text-destructive"
                              aria-label={`Delete ${loan.name}`}
                              onClick={() => {
                                setDeleteTarget(loan.id);
                                setDeleteOpen(true);
                              }}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>Delete loan</TooltipContent>
                        </Tooltip>
                      </>
                    )}
                  </div>
                );

                const fvBadge = (loan: any) => {
                  if (!loan.fvDecision) return null;
                  if (usesFairValue(loan)) return <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded whitespace-nowrap">FV Rate</span>;
                  if (loan.fvDecision === "trivial") return <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded whitespace-nowrap">FV Trivial</span>;
                  return <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-700 bg-slate-200 px-1.5 py-0.5 rounded whitespace-nowrap">FV Immaterial</span>;
                };

                const renderDebtTable = (items: any[]) => (
                  <div className="rounded-lg border overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b bg-muted/50 text-muted-foreground">
                          <th className="text-left font-medium px-4 py-2.5">Name</th>
                          <th className="text-right font-medium px-4 py-2.5">Original</th>
                          <th className="text-right font-medium px-4 py-2.5">Outstanding</th>
                          <th className="text-right font-medium px-4 py-2.5">Current</th>
                          <th className="text-right font-medium px-4 py-2.5">Long Term</th>
                          <th className="text-right font-medium px-4 py-2.5">Rate</th>
                          <th className="text-right font-medium px-4 py-2.5">Term</th>
                          <th className="text-right font-medium px-4 py-2.5">Payment</th>
                          <th className="text-right font-medium px-4 py-2.5 w-28"></th>
                        </tr>
                      </thead>
                      <tbody>
                        {items.map((loan) => {
                          const m = getDebtMetrics(loan);
                          return (
                            <tr key={loan.id} className="border-b last:border-b-0 hover:bg-muted/30 transition-colors">
                              <td className="px-4 py-2.5">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <Link href={`/client/${clientId}/file/${fileId}/loan/${loan.id}`} className="font-medium hover:text-primary hover:underline cursor-pointer">
                                    {loan.name}
                                  </Link>
                                  {fvBadge(loan)}
                                  {renderStatusBadges(loan)}
                                </div>
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums">{formatCurrency(Number(loan.principal))}</td>
                              <td className="px-4 py-2.5 text-right tabular-nums font-medium">{formatCurrency(m.balanceAtYearEnd)}</td>
                              <td className="px-4 py-2.5 text-right tabular-nums">{formatCurrency(m.currentPortion)}</td>
                              <td className="px-4 py-2.5 text-right tabular-nums">{formatCurrency(m.longTermPortion)}</td>
                              <td className="px-4 py-2.5 text-right tabular-nums">{m.effectiveRate.toFixed(2)}%{usesFairValue(loan) && <span className="text-[10px] text-amber-600 font-semibold ml-1">(FV)</span>}</td>
                              <td className="px-4 py-2.5 text-right tabular-nums">{m.termLabel}</td>
                              <td className="px-4 py-2.5 text-right tabular-nums">{formatCurrency(m.regularPayment)}</td>
                              <td className="px-4 py-2.5">{rowActions(loan)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                );

                const renderOperatingTable = (items: any[]) => (
                  <div className="rounded-lg border overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b bg-muted/50 text-muted-foreground">
                          <th className="text-left font-medium px-4 py-2.5">Name</th>
                          <th className="text-right font-medium px-4 py-2.5">Monthly Payment</th>
                          <th className="text-right font-medium px-4 py-2.5">Term</th>
                          <th className="text-right font-medium px-4 py-2.5">Total Commitment</th>
                          <th className="text-right font-medium px-4 py-2.5 w-28"></th>
                        </tr>
                      </thead>
                      <tbody>
                        {items.map((loan) => {
                          const monthly = Number(loan.monthlyPayment ?? 0);
                          const term = loan.termMonths ?? 0;
                          return (
                            <tr key={loan.id} className="border-b last:border-b-0 hover:bg-muted/30 transition-colors">
                              <td className="px-4 py-2.5">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <Link href={`/client/${clientId}/file/${fileId}/loan/${loan.id}`} className="font-medium hover:text-primary hover:underline cursor-pointer">
                                    {loan.name}
                                  </Link>
                                  {renderStatusBadges(loan)}
                                </div>
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums">{formatCurrency(monthly)}</td>
                              <td className="px-4 py-2.5 text-right tabular-nums">{term} months</td>
                              <td className="px-4 py-2.5 text-right tabular-nums font-medium">{formatCurrency(monthly * term)}</td>
                              <td className="px-4 py-2.5">{rowActions(loan)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                );

                const renderGroup = (items: any[], dotClass: string, label: string, table: (items: any[]) => React.ReactNode) =>
                  items.length > 0 && (
                    <div className="space-y-3">
                      <h3 className="text-lg font-display font-semibold flex items-center gap-2">
                        <span className={`inline-block w-2 h-2 rounded-full ${dotClass}`}></span>
                        {label}
                        <span className="text-sm font-normal text-muted-foreground">({items.length})</span>
                      </h3>
                      {loanView === "table" ? (
                        table(items)
                      ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                          {items.map(renderCard)}
                        </div>
                      )}
                    </div>
                  );

                return (
                  <div className="space-y-8">
                    {searchQ && visibleLoans.length === 0 && (loans?.length ?? 0) > 0 && (
                      <Card className="border-dashed border-2 border-muted bg-muted/30">
                        <CardContent className="py-8 text-center space-y-2">
                          <Search className="h-8 w-8 text-muted-foreground mx-auto" />
                          <p className="text-sm text-muted-foreground">
                            No loans or leases match "{loanSearch}".
                          </p>
                        </CardContent>
                      </Card>
                    )}
                    {masterList.map((m) => {
                      const facilities = sortItems(facilitiesByMaster.get(m.id) ?? []);
                      // Hide masters with zero visible facilities only while searching.
                      if (facilities.length === 0 && searchQ) return null;
                      const subtotal = facilities.reduce((s, l) => s + outstandingOf(l), 0);
                      return (
                        <div key={m.id} className="space-y-3 rounded-2xl border bg-muted/20 p-4">
                          <div className="flex items-start justify-between gap-3 flex-wrap">
                            <div className="space-y-0.5">
                              <h3 className="text-lg font-display font-semibold flex items-center gap-2">
                                <Layers className="h-4 w-4 text-primary" />
                                {m.lender}
                                <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground bg-muted rounded px-1.5 py-0.5">Master Agreement</span>
                              </h3>
                              {m.description && <p className="text-sm text-muted-foreground">{m.description}</p>}
                              <p className="text-sm text-muted-foreground">
                                {facilities.length} {facilities.length === 1 ? "facility" : "facilities"} — outstanding subtotal{" "}
                                <span className="font-semibold text-foreground">{formatCurrency(subtotal)}</span>
                                {m.facilityLimit != null && (
                                  <> · overall limit {formatCurrency(Number(m.facilityLimit))}</>
                                )}
                              </p>
                            </div>
                            <div className="flex items-center gap-1">
                              {m.sourceDocumentName && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <a href={`${import.meta.env.BASE_URL}api/master-agreements/${m.id}/source-document`} target="_blank" rel="noreferrer">
                                      <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-primary">
                                        <FileText className="h-4 w-4" />
                                      </Button>
                                    </a>
                                  </TooltipTrigger>
                                  <TooltipContent>View agreement: {m.sourceDocumentName}</TooltipContent>
                                </Tooltip>
                              )}
                              {canWrite && (
                                <>
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-primary" onClick={() => openEditMaster(m)}>
                                        <Pencil className="h-4 w-4" />
                                      </Button>
                                    </TooltipTrigger>
                                    <TooltipContent>Edit master agreement</TooltipContent>
                                  </Tooltip>
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                                        onClick={() => {
                                          setDeleteMasterTarget(m.id);
                                          setDeleteMasterOpen(true);
                                        }}
                                      >
                                        <Trash2 className="h-4 w-4" />
                                      </Button>
                                    </TooltipTrigger>
                                    <TooltipContent>Delete master agreement (facilities become standalone)</TooltipContent>
                                  </Tooltip>
                                </>
                              )}
                            </div>
                          </div>
                          {facilities.length === 0 ? (
                            <p className="text-sm text-muted-foreground border border-dashed rounded-lg p-3">
                              No facilities linked yet. Edit a loan and set its master agreement, or add a new
                              loan and choose this agreement.
                            </p>
                          ) : loanView === "table" ? (
                            renderDebtTable(facilities)
                          ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                              {facilities.map(renderCard)}
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {renderGroup(regularLoans, "bg-primary", "Loans", renderDebtTable)}
                    {renderGroup(capitalLeases, "bg-primary", "Capital Leases", renderDebtTable)}
                    {renderGroup(operatingLeases, "bg-primary", "Operating Leases", renderOperatingTable)}
                  </div>
                );
              })()}
            </TabsContent>

            <TabsContent value="summary" className="space-y-8">
              {(() => {
                const regularLoans = loans?.filter((l) => {
                  const isOperating = isOperatingLeaseLoan(l);
                  return !l.isCapitalLease && !isOperating;
                }) ?? [];
                const capitalLeases = loans?.filter((l) => l.isCapitalLease) ?? [];

                // Pre-compute individual schedules
                const loanSchedules = regularLoans.map((item) => ({
                  name: item.name,
                  schedule: calculateBookedSchedule(withPredecessor(item) as any).schedule,
                }));
                const leaseSchedules = capitalLeases.map((item) => ({
                  name: item.name,
                  schedule: calculateBookedSchedule(withPredecessor(item) as any).schedule,
                }));

                const maxLoanPeriods = Math.max(0, ...loanSchedules.map((s) => s.schedule.length));
                const maxLeasePeriods = Math.max(0, ...leaseSchedules.map((s) => s.schedule.length));

                const buildCombinedRows = (schedules: { name: string; schedule: any[] }[], maxPeriods: number) => {
                  const rows: { period: number; date: Date | null; totalPayment: number; totalPrincipal: number; totalInterest: number; balance: number; details: { name: string; payment: number; principal: number; interest: number; balance: number }[] }[] = [];
                  for (let i = 0; i < maxPeriods; i++) {
                    const period = i + 1;
                    const details = schedules.map((s) => {
                      const row = s.schedule[i];
                      if (!row) return { name: s.name, payment: 0, principal: 0, interest: 0, balance: 0 };
                      return { name: s.name, payment: row.payment, principal: row.principal, interest: row.interest, balance: row.balance };
                    });
                    const totalPayment = details.reduce((sum, d) => sum + d.payment, 0);
                    const totalPrincipal = details.reduce((sum, d) => sum + d.principal, 0);
                    const totalInterest = details.reduce((sum, d) => sum + d.interest, 0);
                    const balance = details.reduce((sum, d) => sum + d.balance, 0);
                    const firstDate = schedules.map((s) => s.schedule[i]?.date).find((d) => d != null) ?? null;
                    rows.push({ period, date: firstDate, totalPayment, totalPrincipal, totalInterest, balance, details });
                  }
                  return rows;
                };

                const loanRows = buildCombinedRows(loanSchedules, maxLoanPeriods);
                const leaseRows = buildCombinedRows(leaseSchedules, maxLeasePeriods);

                // Highlight the last period in each fiscal year, matching the
                // individual loan schedule tables.
                const fyeDate = file?.fiscalYearEnd ? parseISO(file.fiscalYearEnd) : null;
                const fiscalYearOf = (date: Date) => {
                  if (!fyeDate) return date.getFullYear();
                  let fy = date.getFullYear();
                  if (isAfter(date, new Date(fy, fyeDate.getUTCMonth(), fyeDate.getUTCDate()))) fy++;
                  return fy;
                };
                const isFyeRow = (rows: { date: Date | null }[], i: number) => {
                  const d = rows[i]?.date;
                  if (!d || !fyeDate) return false;
                  const next = rows[i + 1]?.date;
                  if (!next) return true;
                  return fiscalYearOf(next) !== fiscalYearOf(d);
                };
                const fyeBadge = (
                  <span className="text-[10px] font-semibold uppercase tracking-wide rounded bg-primary/15 text-primary px-1.5 py-0.5 whitespace-nowrap">
                    FYE
                  </span>
                );

                // Per-loan summary metrics for the "By Loan" view.
                const getSummaryMetrics = (loan: any) => {
                  const effectiveRate = effectiveLoanRate(loan);
                  const result = calculateBookedSchedule(withPredecessor(loan) as any);
                  const reportYearEnd = parseISO(loan.fiscalYearEnd ?? file?.fiscalYearEnd ?? format(new Date(), "yyyy-MM-dd"));
                  const priorYearEnd = new Date(reportYearEnd);
                  priorYearEnd.setFullYear(priorYearEnd.getFullYear() - 1);
                  const outstanding = result.schedule.filter((row) => !isAfter(row.date, reportYearEnd)).slice(-1)[0]?.balance ?? (Number(loan.principal) - Number(loan.downPayment ?? 0));
                  const currentPortion = currentDebtPortion(result.schedule, reportYearEnd, outstanding);
                  const scheduledLongTerm = Math.max(0, outstanding - currentPortion);
                  const hasViolation = !!loan.covenantViolation;
                  const fyRows = result.schedule.filter((row) => isAfter(row.date, priorYearEnd) && !isAfter(row.date, reportYearEnd));
                  const fyInterest = fyRows.reduce((sum, row) => sum + row.interest, 0);
                  const fyPrincipal = fyRows.reduce((sum, row) => sum + row.principal, 0);
                  return {
                    effectiveRate,
                    outstanding,
                    currentPortion: hasViolation ? outstanding : currentPortion,
                    longTermPortion: hasViolation ? 0 : scheduledLongTerm,
                    fyInterest,
                    fyPrincipal,
                  };
                };

                const renderByLoanTable = (items: any[], title: string, description: string) => {
                  const metrics = items.map((loan) => ({ loan, m: getSummaryMetrics(loan) }));
                  const totals = metrics.reduce(
                    (acc, { loan, m }) => ({
                      original: acc.original + Number(loan.principal),
                      outstanding: acc.outstanding + m.outstanding,
                      current: acc.current + m.currentPortion,
                      longTerm: acc.longTerm + m.longTermPortion,
                      interest: acc.interest + m.fyInterest,
                      principal: acc.principal + m.fyPrincipal,
                    }),
                    { original: 0, outstanding: 0, current: 0, longTerm: 0, interest: 0, principal: 0 },
                  );
                  return (
                    <Card>
                      <CardHeader>
                        <CardTitle className="font-display">{title}</CardTitle>
                        <CardDescription>{description}</CardDescription>
                      </CardHeader>
                      <CardContent className="p-0">
                        <div className="overflow-x-auto">
                          <table className="w-full text-sm">
                            <thead className="bg-muted/50">
                              <tr>
                                <th className="text-left p-2 font-medium">Name</th>
                                <th className="text-right p-2 font-medium">Original</th>
                                <th className="text-right p-2 font-medium">Outstanding</th>
                                <th className="text-right p-2 font-medium">Current</th>
                                <th className="text-right p-2 font-medium">Long Term</th>
                                <th className="text-right p-2 font-medium">Rate</th>
                                <th className="text-right p-2 font-medium">Interest (FY)</th>
                                <th className="text-right p-2 font-medium">Principal Paid (FY)</th>
                              </tr>
                            </thead>
                            <tbody>
                              {metrics.map(({ loan, m }, i) => (
                                <tr key={loan.id} className={`border-b hover:bg-muted/30 ${i % 2 === 1 ? "bg-muted/20" : ""}`}>
                                  <td className="p-2">
                                    <Link href={`/client/${clientId}/file/${fileId}/loan/${loan.id}`} className="font-medium hover:text-primary hover:underline cursor-pointer">
                                      {loan.name}
                                    </Link>
                                  </td>
                                  <td className="p-2 text-right tabular-nums">{formatCurrency(Number(loan.principal))}</td>
                                  <td className="p-2 text-right tabular-nums font-medium">{formatCurrency(m.outstanding)}</td>
                                  <td className="p-2 text-right tabular-nums">{formatCurrency(m.currentPortion)}</td>
                                  <td className="p-2 text-right tabular-nums">{formatCurrency(m.longTermPortion)}</td>
                                  <td className="p-2 text-right tabular-nums">{m.effectiveRate.toFixed(2)}%{usesFairValue(loan) && <span className="text-[10px] text-amber-600 font-semibold ml-1">(FV)</span>}</td>
                                  <td className="p-2 text-right tabular-nums">{formatCurrency(m.fyInterest)}</td>
                                  <td className="p-2 text-right tabular-nums">{formatCurrency(m.fyPrincipal)}</td>
                                </tr>
                              ))}
                              <tr className="bg-muted/50 font-bold border-t-2">
                                <td className="p-2 font-bold">Total</td>
                                <td className="p-2 text-right font-bold tabular-nums">{formatCurrency(totals.original)}</td>
                                <td className="p-2 text-right font-bold tabular-nums">{formatCurrency(totals.outstanding)}</td>
                                <td className="p-2 text-right font-bold tabular-nums">{formatCurrency(totals.current)}</td>
                                <td className="p-2 text-right font-bold tabular-nums">{formatCurrency(totals.longTerm)}</td>
                                <td className="p-2"></td>
                                <td className="p-2 text-right font-bold tabular-nums">{formatCurrency(totals.interest)}</td>
                                <td className="p-2 text-right font-bold tabular-nums">{formatCurrency(totals.principal)}</td>
                              </tr>
                            </tbody>
                          </table>
                        </div>
                      </CardContent>
                    </Card>
                  );
                };

                const viewToggle = (
                  <div className="flex items-center gap-1 rounded-lg bg-muted p-1 text-sm w-fit">
                    <button
                      type="button"
                      aria-pressed={summaryView === "combined"}
                      onClick={() => setSummaryView("combined")}
                      className={`inline-flex items-center justify-center rounded-md px-3 py-1.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${summaryView === "combined" ? "bg-background text-foreground shadow" : "text-muted-foreground hover:text-foreground"}`}
                    >
                      Combined Schedule
                    </button>
                    <button
                      type="button"
                      aria-pressed={summaryView === "byloan"}
                      onClick={() => setSummaryView("byloan")}
                      className={`inline-flex items-center justify-center rounded-md px-3 py-1.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${summaryView === "byloan" ? "bg-background text-foreground shadow" : "text-muted-foreground hover:text-foreground"}`}
                    >
                      By Loan
                    </button>
                  </div>
                );

                if (summaryView === "byloan") {
                  return (
                    <div className="space-y-8">
                      {viewToggle}
                      {regularLoans.length > 0 && renderByLoanTable(regularLoans, "Loan Summary", `${regularLoans.length} loan${regularLoans.length !== 1 ? "s" : ""} — balances and current-year activity as at ${file?.fiscalYearEnd ? format(parseISO(file.fiscalYearEnd), "MMMM d, yyyy") : "year end"}`)}
                      {capitalLeases.length > 0 && renderByLoanTable(capitalLeases, "Capital Lease Summary", `${capitalLeases.length} capital lease${capitalLeases.length !== 1 ? "s" : ""} — balances and current-year activity as at ${file?.fiscalYearEnd ? format(parseISO(file.fiscalYearEnd), "MMMM d, yyyy") : "year end"}`)}
                      {regularLoans.length === 0 && capitalLeases.length === 0 && (
                        <div className="text-center py-12 text-muted-foreground">
                          No loans or capital leases to summarize.
                        </div>
                      )}
                    </div>
                  );
                }

                return (
                  <div className="space-y-8">
                    {viewToggle}
                    {loanRows.length > 0 && (
                      <Card>
                        <CardHeader>
                          <CardTitle className="font-display">Combined Loan Schedule</CardTitle>
                          <CardDescription>{regularLoans.length} loan{regularLoans.length !== 1 ? "s" : ""} aggregated by period</CardDescription>
                        </CardHeader>
                        <CardContent className="p-0">
                          <div className="max-h-[600px] overflow-auto">
                            <table className="w-full text-sm">
                              <thead className="bg-muted/50 sticky top-0">
                                <tr>
                                  <th className="text-left p-2 font-medium">Period</th>
                                  <th className="text-left p-2 font-medium">Date</th>
                                  <th className="text-right p-2 font-medium">Payment</th>
                                  <th className="text-right p-2 font-medium">Principal</th>
                                  <th className="text-right p-2 font-medium">Interest</th>
                                  <th className="text-right p-2 font-medium">Balance</th>
                                </tr>
                              </thead>
                              <tbody>
                                {loanRows.map((row, i) => (
                                  <tr key={row.period} className={`border-b hover:bg-muted/30 ${isFyeRow(loanRows, i) ? "bg-primary/10 font-semibold border-b-2 border-primary/30" : i % 2 === 1 ? "bg-muted/20" : ""}`}>
                                    <td className="p-2">{row.period}</td>
                                    <td className="p-2">
                                      <div className="flex items-center gap-2">
                                        <span>{row.date ? format(row.date, "MMM d, yyyy") : "-"}</span>
                                        {isFyeRow(loanRows, i) && fyeBadge}
                                      </div>
                                    </td>
                                    <td className="p-2 text-right">{formatCurrency(row.totalPayment)}</td>
                                    <td className="p-2 text-right">{formatCurrency(row.totalPrincipal)}</td>
                                    <td className="p-2 text-right">{formatCurrency(row.totalInterest)}</td>
                                    <td className="p-2 text-right font-semibold">{formatCurrency(row.balance)}</td>
                                  </tr>
                                ))}
                                <tr className="bg-muted/50 font-bold border-t-2">
                                  <td className="p-2 font-bold">Total</td>
                                  <td className="p-2">-</td>
                                  <td className="p-2 text-right font-bold">{formatCurrency(loanRows.reduce((s, r) => s + r.totalPayment, 0))}</td>
                                  <td className="p-2 text-right font-bold">{formatCurrency(loanRows.reduce((s, r) => s + r.totalPrincipal, 0))}</td>
                                  <td className="p-2 text-right font-bold">{formatCurrency(loanRows.reduce((s, r) => s + r.totalInterest, 0))}</td>
                                  <td className="p-2 text-right">-</td>
                                </tr>
                              </tbody>
                            </table>
                          </div>
                        </CardContent>
                      </Card>
                    )}
                    {leaseRows.length > 0 && (
                      <Card>
                        <CardHeader>
                          <CardTitle className="font-display">Combined Capital Lease Schedule</CardTitle>
                          <CardDescription>{capitalLeases.length} capital lease{capitalLeases.length !== 1 ? "s" : ""} aggregated by period</CardDescription>
                        </CardHeader>
                        <CardContent className="p-0">
                          <div className="max-h-[600px] overflow-auto">
                            <table className="w-full text-sm">
                              <thead className="bg-muted/50 sticky top-0">
                                <tr>
                                  <th className="text-left p-2 font-medium">Period</th>
                                  <th className="text-left p-2 font-medium">Date</th>
                                  <th className="text-right p-2 font-medium">Payment</th>
                                  <th className="text-right p-2 font-medium">Principal</th>
                                  <th className="text-right p-2 font-medium">Interest</th>
                                  <th className="text-right p-2 font-medium">Balance</th>
                                </tr>
                              </thead>
                              <tbody>
                                {leaseRows.map((row, i) => (
                                  <tr key={row.period} className={`border-b hover:bg-muted/30 ${isFyeRow(leaseRows, i) ? "bg-primary/10 font-semibold border-b-2 border-primary/30" : i % 2 === 1 ? "bg-muted/20" : ""}`}>
                                    <td className="p-2">{row.period}</td>
                                    <td className="p-2">
                                      <div className="flex items-center gap-2">
                                        <span>{row.date ? format(row.date, "MMM d, yyyy") : "-"}</span>
                                        {isFyeRow(leaseRows, i) && fyeBadge}
                                      </div>
                                    </td>
                                    <td className="p-2 text-right">{formatCurrency(row.totalPayment)}</td>
                                    <td className="p-2 text-right">{formatCurrency(row.totalPrincipal)}</td>
                                    <td className="p-2 text-right">{formatCurrency(row.totalInterest)}</td>
                                    <td className="p-2 text-right font-semibold">{formatCurrency(row.balance)}</td>
                                  </tr>
                                ))}
                                <tr className="bg-muted/50 font-bold border-t-2">
                                  <td className="p-2 font-bold">Total</td>
                                  <td className="p-2">-</td>
                                  <td className="p-2 text-right font-bold">{formatCurrency(leaseRows.reduce((s, r) => s + r.totalPayment, 0))}</td>
                                  <td className="p-2 text-right font-bold">{formatCurrency(leaseRows.reduce((s, r) => s + r.totalPrincipal, 0))}</td>
                                  <td className="p-2 text-right font-bold">{formatCurrency(leaseRows.reduce((s, r) => s + r.totalInterest, 0))}</td>
                                  <td className="p-2 text-right">-</td>
                                </tr>
                              </tbody>
                            </table>
                          </div>
                        </CardContent>
                      </Card>
                    )}
                    {loanRows.length === 0 && leaseRows.length === 0 && (
                      <div className="text-center py-12 text-muted-foreground">
                        No loans or capital leases to summarize.
                      </div>
                    )}
                  </div>
                );
              })()}
            </TabsContent>

                        <TabsContent value="presentation" className="space-y-6">
              {disclosureModel instanceof DisclosureEvidenceError ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 dark:bg-amber-950/40 p-6 flex flex-col items-center justify-center text-center space-y-3">
                  <div className="h-12 w-12 rounded-full bg-amber-100 dark:bg-amber-900/50 flex items-center justify-center">
                    <AlertTriangle className="h-6 w-6 text-amber-700 dark:text-amber-300" />
                  </div>
                  <div>
                    <h3 className="text-lg font-semibold text-amber-800 dark:text-amber-200">Presentation & Disclosure Unavailable</h3>
                    <p className="mt-1 text-sm text-amber-700 dark:text-amber-300 max-w-md mx-auto">
                      {disclosureModel.message}
                    </p>
                  </div>
                </div>
              ) : disclosureModel && (
                <>
                  <div className="flex items-center justify-between flex-wrap gap-4">
                    <div>
                      <h2 className="text-xl font-bold tracking-tight">Presentation & Disclosure</h2>
                      <p className="text-sm text-muted-foreground mt-0.5 max-w-2xl">
                        {disclosureModel.scopeStatement}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-2 h-9"
                        onClick={async () => {
                          if (disclosureModel && !(disclosureModel instanceof DisclosureEvidenceError)) {
                            await downloadPresentationDisclosureDocx(disclosureModel);
                          }
                        }}
                      >
                        <FileText className="h-4 w-4" /> Word Disclosure
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-2 h-9"
                        onClick={() => {
                          if (disclosureModel && !(disclosureModel instanceof DisclosureEvidenceError)) {
                            downloadPresentationDisclosurePdf(disclosureModel);
                          }
                        }}
                      >
                        <FileText className="h-4 w-4" /> PDF Report
                      </Button>
                    </div>
                  </div>

                  <div className="text-xs text-muted-foreground bg-muted/30 rounded-lg p-3 border border-border/50 font-mono tracking-tight flex flex-col gap-1 overflow-x-auto whitespace-nowrap">
                    <div><span className="font-semibold text-foreground">Model:</span> {disclosureModel.modelVersion} <span className="opacity-50">|</span> <span className="font-semibold text-foreground">Fingerprint:</span> {disclosureModel.modelFingerprint}</div>
                    <div><span className="font-semibold text-foreground">Calculation Versions:</span> {disclosureModel.evidence.calculationVersions.join(", ") || "not supplied"}</div>
                    <div><span className="font-semibold text-foreground">Revisions:</span> {disclosureModel.evidence.revisionFingerprints.join(", ") || "not supplied"}</div>
                    <div><span className="font-semibold text-foreground">Event Sets:</span> {disclosureModel.evidence.eventSetFingerprints.join(", ") || "none"}</div>
                    <div><span className="font-semibold text-foreground">Rate Sets:</span> {disclosureModel.evidence.rateSetIds.join(", ") || "none"}</div>
                    <div><span className="font-semibold text-foreground">Inputs:</span> {disclosureModel.evidence.inputFingerprints.join(", ") || "none"}</div>
                  </div>

                  {(() => {
                    const comparative = disclosureModel.comparativeFiscalYearEnd != null;
                    const fmtFy = (d: string) => format(parseISO(d), "MMM d, yyyy");
                    const renderAmountRow = (label: string, value: any) => {
                      if (value.current === 0 && (value.comparative == null || value.comparative === 0)) return null;
                      return (
                        <tr key={label} className="border-t border-border/50">
                          <td className="py-2 pr-4">{label}</td>
                          <td className="py-2 text-right font-semibold">{formatCurrency(value.current)}</td>
                          {comparative && (
                            <td className="py-2 text-right">{value.comparative == null ? "—" : formatCurrency(value.comparative)}</td>
                          )}
                        </tr>
                      );
                    };

                    const renderMaturityRow = (row: any) => {
                      if (row.total === 0) return null;
                      return (
                        <tr key={row.label} className="border-t border-border/50">
                          <td className="py-2 pr-4">{row.label}</td>
                          <td className="py-2 text-right">{formatCurrency(row.loans)}</td>
                          <td className="py-2 text-right">{formatCurrency(row.capitalLeases)}</td>
                          <td className="py-2 text-right">{formatCurrency(row.operatingLeases)}</td>
                          <td className="py-2 text-right font-semibold">{formatCurrency(row.total)}</td>
                        </tr>
                      );
                    };

                    const bsRows = [
                      renderAmountRow("Loans — current", disclosureModel.balanceSheet.loans.current),
                      renderAmountRow("Loans — non-current", disclosureModel.balanceSheet.loans.nonCurrent),
                      renderAmountRow("Loans — total", disclosureModel.balanceSheet.loans.total),
                      renderAmountRow("Capital leases — current", disclosureModel.balanceSheet.capitalLeases.current),
                      renderAmountRow("Capital leases — non-current", disclosureModel.balanceSheet.capitalLeases.nonCurrent),
                      renderAmountRow("Capital leases — total", disclosureModel.balanceSheet.capitalLeases.total),
                      renderAmountRow("Total debt — current", disclosureModel.balanceSheet.totalDebt.current),
                      renderAmountRow("Total debt — non-current", disclosureModel.balanceSheet.totalDebt.nonCurrent),
                      renderAmountRow("Total debt", disclosureModel.balanceSheet.totalDebt.total),
                      renderAmountRow("Operating lease commitments", disclosureModel.balanceSheet.operatingLeases.commitments),
                      renderAmountRow("Deferred rent asset", disclosureModel.balanceSheet.operatingLeases.deferredRentAsset),
                      renderAmountRow("Deferred rent liability", disclosureModel.balanceSheet.operatingLeases.deferredRentLiability),
                      renderAmountRow("Lease incentive liability — current", disclosureModel.balanceSheet.operatingLeases.incentiveCurrent),
                      renderAmountRow("Lease incentive liability — non-current", disclosureModel.balanceSheet.operatingLeases.incentiveNonCurrent),
                    ].filter(Boolean);

                    const opRows = [
                      renderAmountRow("Interest expense", disclosureModel.operations.interestExpense),
                      renderAmountRow("Straight-line rent expense", disclosureModel.operations.straightLineRentExpense),
                      renderAmountRow("Lease inducement amortization", disclosureModel.operations.leaseInducementAmortization),
                    ].filter(Boolean);

                    const cfRows = [
                      renderAmountRow("Proceeds from long-term debt", disclosureModel.cashFlows.loanProceeds),
                      renderAmountRow("Repayment of long-term debt", disclosureModel.cashFlows.loanPrincipalRepayments),
                      renderAmountRow("Capital lease principal repayments", disclosureModel.cashFlows.capitalLeasePrincipalRepayments),
                      renderAmountRow("Operating lease payments", disclosureModel.cashFlows.operatingLeasePayments),
                      renderAmountRow("Lease inducements received in cash", disclosureModel.cashFlows.cashLeaseInducements),
                    ].filter(Boolean);

                    const ncRows = [
                      renderAmountRow("Non-cash lease inducements", disclosureModel.nonCashItems.leaseInducements),
                    ].filter(Boolean);

                    return (
                      <div className="space-y-6">
                        {bsRows.length > 0 && (
                          <div className="rounded-xl border border-border/60 bg-card p-6 shadow-sm space-y-4 tabular-nums">
                            <h2 className="text-lg font-display font-semibold border-b pb-3">Balance Sheet Presentation</h2>
                            <div className="overflow-x-auto text-sm">
                              <table className="w-full text-left">
                                <thead>
                                  <tr>
                                    <th className="pb-2 font-medium text-muted-foreground w-1/2">Item</th>
                                    <th className="pb-2 font-medium text-muted-foreground text-right">{fmtFy(disclosureModel.reportingFiscalYearEnd)}</th>
                                    {comparative && <th className="pb-2 font-medium text-muted-foreground text-right">{disclosureModel.comparativeFiscalYearEnd ? fmtFy(disclosureModel.comparativeFiscalYearEnd) : ""}</th>}
                                  </tr>
                                </thead>
                                <tbody>{bsRows}</tbody>
                              </table>
                            </div>
                          </div>
                        )}

                        {opRows.length > 0 && (
                          <div className="rounded-xl border border-border/60 bg-card p-6 shadow-sm space-y-4 tabular-nums">
                            <h2 className="text-lg font-display font-semibold border-b pb-3">Statement of Operations</h2>
                            <div className="overflow-x-auto text-sm">
                              <table className="w-full text-left">
                                <thead>
                                  <tr>
                                    <th className="pb-2 font-medium text-muted-foreground w-1/2">Item</th>
                                    <th className="pb-2 font-medium text-muted-foreground text-right">{fmtFy(disclosureModel.reportingFiscalYearEnd)}</th>
                                    {comparative && <th className="pb-2 font-medium text-muted-foreground text-right">{disclosureModel.comparativeFiscalYearEnd ? fmtFy(disclosureModel.comparativeFiscalYearEnd) : ""}</th>}
                                  </tr>
                                </thead>
                                <tbody>{opRows}</tbody>
                              </table>
                            </div>
                          </div>
                        )}

                        {cfRows.length > 0 && (
                          <div className="rounded-xl border border-border/60 bg-card p-6 shadow-sm space-y-4 tabular-nums">
                            <h2 className="text-lg font-display font-semibold border-b pb-3">Cash Flows — Relevant Items</h2>
                            <div className="overflow-x-auto text-sm">
                              <table className="w-full text-left">
                                <thead>
                                  <tr>
                                    <th className="pb-2 font-medium text-muted-foreground w-1/2">Item</th>
                                    <th className="pb-2 font-medium text-muted-foreground text-right">{fmtFy(disclosureModel.reportingFiscalYearEnd)}</th>
                                    {comparative && <th className="pb-2 font-medium text-muted-foreground text-right">{disclosureModel.comparativeFiscalYearEnd ? fmtFy(disclosureModel.comparativeFiscalYearEnd) : ""}</th>}
                                  </tr>
                                </thead>
                                <tbody>{cfRows}</tbody>
                              </table>
                            </div>
                            <p className="text-xs text-muted-foreground italic">Interest paid is not presented in this cash-flow disclosure.</p>
                          </div>
                        )}

                        {ncRows.length > 0 && (
                          <div className="rounded-xl border border-border/60 bg-card p-6 shadow-sm space-y-4 tabular-nums">
                            <h2 className="text-lg font-display font-semibold border-b pb-3">Non-cash Transactions</h2>
                            <div className="overflow-x-auto text-sm">
                              <table className="w-full text-left">
                                <thead>
                                  <tr>
                                    <th className="pb-2 font-medium text-muted-foreground w-1/2">Item</th>
                                    <th className="pb-2 font-medium text-muted-foreground text-right">{fmtFy(disclosureModel.reportingFiscalYearEnd)}</th>
                                    {comparative && <th className="pb-2 font-medium text-muted-foreground text-right">{disclosureModel.comparativeFiscalYearEnd ? fmtFy(disclosureModel.comparativeFiscalYearEnd) : ""}</th>}
                                  </tr>
                                </thead>
                                <tbody>{ncRows}</tbody>
                              </table>
                            </div>
                          </div>
                        )}

                        {disclosureModel.maturities.length > 0 && (
                          <div className="rounded-xl border border-border/60 bg-card p-6 shadow-sm space-y-4 tabular-nums">
                            <h2 className="text-lg font-display font-semibold border-b pb-3">Contractual Maturities</h2>
                            <div className="overflow-x-auto text-sm">
                              <table className="w-full text-left">
                                <thead>
                                  <tr>
                                    <th className="pb-2 font-medium text-muted-foreground">Fiscal year</th>
                                    <th className="pb-2 font-medium text-muted-foreground text-right">Loans</th>
                                    <th className="pb-2 font-medium text-muted-foreground text-right">Capital leases</th>
                                    <th className="pb-2 font-medium text-muted-foreground text-right">Operating leases</th>
                                    <th className="pb-2 font-medium text-muted-foreground text-right">Total</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {disclosureModel.maturities.map(renderMaturityRow)}
                                </tbody>
                              </table>
                            </div>
                            <p className="text-xs text-muted-foreground italic">Loan and capital-lease maturities include explicit balloons and contractual residual balances due at maturity.</p>
                          </div>
                        )}

                        {disclosureModel.securityAndCovenants.length > 0 && (
                          <div className="rounded-xl border border-border/60 bg-card p-6 shadow-sm space-y-4">
                            <h2 className="text-lg font-display font-semibold border-b pb-3">Security & Covenants</h2>
                            <div className="overflow-x-auto text-sm">
                              <table className="w-full text-left min-w-[600px]">
                                <thead>
                                  <tr>
                                    <th className="pb-2 font-medium text-muted-foreground w-1/4">Agreement</th>
                                    <th className="pb-2 font-medium text-muted-foreground w-1/4">Counterparty</th>
                                    <th className="pb-2 font-medium text-muted-foreground w-1/4">Security</th>
                                    <th className="pb-2 font-medium text-muted-foreground w-1/4">Covenants / status</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {disclosureModel.securityAndCovenants.map((item) => (
                                    <tr key={item.agreementId} className="border-t border-border/50">
                                      <td className="py-2 pr-4">{item.agreementName}</td>
                                      <td className="py-2 pr-4">{item.counterparty ?? "—"}</td>
                                      <td className="py-2 pr-4">{item.security.join("; ") || "—"}</td>
                                      <td className="py-2">
                                        <div className="flex flex-col gap-1">
                                          <span>{item.covenant ?? "—"}</span>
                                          {item.covenantViolation && (
                                            <span className="text-xs font-semibold text-rose-700 bg-rose-100 dark:bg-rose-900/30 px-1.5 py-0.5 rounded-sm inline-flex w-fit">
                                              Covenant violation at reporting date
                                            </span>
                                          )}
                                        </div>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}

                        {disclosureModel.transitions.length > 0 && (
                          <div className="rounded-xl border border-border/60 bg-card p-6 shadow-sm space-y-4">
                            <h2 className="text-lg font-display font-semibold border-b pb-3">Agreement Transitions</h2>
                            <div className="overflow-x-auto text-sm">
                              <table className="w-full text-left min-w-[600px]">
                                <thead>
                                  <tr>
                                    <th className="pb-2 font-medium text-muted-foreground">Successor</th>
                                    <th className="pb-2 font-medium text-muted-foreground">Predecessor</th>
                                    <th className="pb-2 font-medium text-muted-foreground">Effective date</th>
                                    <th className="pb-2 font-medium text-muted-foreground">Treatment</th>
                                    <th className="pb-2 font-medium text-muted-foreground">Presentation</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {disclosureModel.transitions.map((item) => (
                                    <tr key={`${item.successorAgreementId}-${item.predecessorAgreementId}`} className="border-t border-border/50">
                                      <td className="py-2 pr-4"><code className="text-xs bg-muted px-1 py-0.5 rounded">{item.successorAgreementId.slice(0, 8)}</code></td>
                                      <td className="py-2 pr-4"><code className="text-xs bg-muted px-1 py-0.5 rounded">{item.predecessorAgreementId.slice(0, 8)}</code></td>
                                      <td className="py-2 pr-4">{format(parseISO(item.effectiveDate), "MMM d, yyyy")}</td>
                                      <td className="py-2 pr-4"><span className="capitalize">{item.treatment.replace(/_/g, " ")}</span></td>
                                      <td className="py-2 text-muted-foreground">Single accounting timeline; predecessor and successor are not double counted</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </>
              )}
            </TabsContent>

          </Tabs>
        </main>
      </div>

      <Dialog
        open={createOpen}
          onOpenChange={(open) => {
            setCreateOpen(open);
            if (!open) setConfirmedImportedEvents([]);
          if (!open) setEditingLoanId(null);
        }}
      >
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="font-display">
              {(() => {
                if (!editingLoanId) return form.isCapitalLease ? "Add New Capital Lease" : "Add New Loan";
                const loan = loans?.find((l) => l.id === editingLoanId);
                if (!loan) return "Edit Loan";
                const isOperating = isOperatingLeaseLoan(loan);
                if (loan.isCapitalLease) return "Edit Capital Lease";
                if (isOperating) return "Edit Operating Lease";
                return "Edit Loan";
              })()}
            </DialogTitle>
            <DialogDescription>
              {(() => {
                if (!editingLoanId) return form.isCapitalLease ? "Create a new capital lease entry." : "Create a new loan entry.";
                const loan = loans?.find((l) => l.id === editingLoanId);
                if (!loan) return "Update loan parameters.";
                const isOperating = isOperatingLeaseLoan(loan);
                if (loan.isCapitalLease || isOperating) return "Update lease parameters. To re-run the assessment, use the Reevaluate Lease button on the detail page.";
                return "Update loan parameters.";
              })()}
            </DialogDescription>
          </DialogHeader>
          {formMode === "loan" && (masters?.length ?? 0) > 0 && (
            <div className="space-y-1.5 rounded-lg border bg-muted/20 p-3">
              <Label className="flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-primary" />
                Master Agreement
              </Label>
              <Select
                value={formMasterId ?? "none"}
                onValueChange={(v) => {
                  const nextId = v === "none" ? null : v;
                  setFormMasterId(nextId);
                  // Inherit the master's lender and security as defaults, but only
                  // into fields the user hasn't filled — anything already entered
                  // is treated as a facility-level override and left alone. The
                  // master's security wording is copied into the facility's own
                  // security clauses so it persists even if the master is later
                  // deleted and the facility reverts to standalone.
                  if (nextId) {
                    const m = masters?.find((x) => x.id === nextId);
                    if (m) {
                      setForm((prev) => ({
                        ...prev,
                        counterparty: prev.counterparty ?? m.lender,
                        securityClauses:
                          prev.securityClauses.length > 0
                            ? prev.securityClauses
                            : m.securityDescription
                              ? [m.securityDescription]
                              : prev.securityClauses,
                      }));
                    }
                  }
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Standalone loan (no master agreement)" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Standalone loan (no master agreement)</SelectItem>
                  {(masters ?? []).map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.lender}
                      {m.description ? ` — ${m.description.slice(0, 40)}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {formMasterId
                  ? "This facility inherits the master's lender and security as defaults — any field you fill in below overrides the master for this facility only."
                  : "Link this loan to a master financing agreement to group it with the lender's other facilities."}
              </p>
            </div>
          )}
          <LoanFormFields key={form.importedDurationMonths ? "import" : "standard"} form={form} setForm={setForm} mode={formMode}
            onReviewAssessment={!editingLoanId && formMode === "capital_lease" && assessmentResult?.isCapitalLease ? () => {
              setReviewingFormAssessment(true);
              setImportedAnswers(assessmentAnswersForReview(assessmentResult.answers));
              setImportedLeaseMeta({ name: form.name, lessor: form.counterparty, startDate: form.startDate, agreementNumber: form.agreementNumber });
              setAssessmentOpen(true);
            } : undefined} />
          <ModificationAssessment
            key={`${editingLoanId ?? "new"}-${modification.predecessorAgreementId ?? "none"}`}
            agreements={[...(loans ?? []), ...(priorLoans ?? [])].filter((item, index, all) => all.findIndex((other) => other.id === item.id) === index)}
            currentAgreementId={editingLoanId ?? undefined}
            successor={form}
            mode={formMode}
            initialPredecessorId={modification.predecessorAgreementId}
            initialEffectiveDate={modification.modificationEffectiveDate}
            initialAssessment={modification.modificationAssessment}
            onChange={setModification}
          />
          {importFindings.length > 0 && (
            <div className="rounded-md border border-destructive bg-destructive/10 p-4 space-y-3">
              <div className="flex items-center gap-2 text-destructive font-medium">
                <AlertTriangle className="h-5 w-5" />
                <span>Unresolved Import Findings</span>
              </div>
              <ul className="space-y-2">
                {importFindings.map((finding, idx) => (
                  <li key={idx} className="text-sm">
                    <strong>{finding.observationDate}:</strong> {finding.reason}
                    <div className="text-muted-foreground mt-1 bg-background/50 p-2 rounded">{finding.action}</div>
                  </li>
                ))}
              </ul>
              <Button size="sm" variant="outline" onClick={() => setImportFindings([])}>
                Mark as Resolved
              </Button>
            </div>
          )}
          <DialogFooter className="flex-wrap">
            <LeaseSaveStatus ending={form.leaseEndingTerms} validationError={validateLoanForm(form, formMode)} />
            <Button variant="outline" onClick={() => { setCreateOpen(false); setEditingLoanId(null); setConfirmedImportedEvents([]); setImportFindings([]); }}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (importFindings.length > 0) {
                  toast({ title: "Unresolved findings", description: "Please resolve import findings before saving.", variant: "destructive" });
                  return;
                }
                const validationError = validateLoanForm(form, formMode);
                if (validationError) {
                  toast({ title: "Missing information", description: validationError, variant: "destructive" });
                  return;
                }
                {
                  if (editingLoanId) {
                    updateLoan.mutate({
                      id: editingLoanId,
                      data: {
                        name: form.name,
                        description: form.description || undefined,
                        fileReference: form.fileReference?.trim() || null,
                        agreementNumber: form.agreementNumber?.trim() || null,
                        counterparty: form.counterparty,
                        isCapitalLease: form.isCapitalLease,
                        principal: form.principal,
                        downPayment: form.downPayment,
                        interestRate: Number(form.interestRate),
                        leaseAssessmentRate: form.leaseAssessmentRate,
                        rateType: form.rateType,
                        rateBenchmark: form.rateType === "prime_linked"
                          ? form.rateBenchmark === "boc_v80691311" ? "boc_v80691311" : undefined
                          : null,
                        contractualPrimeName: form.contractualPrimeName,
                        benchmarkEquivalentToContractualPrime: form.benchmarkEquivalentToContractualPrime,
                        rateSpread: form.rateSpread,
                        rateResetFrequency: form.rateResetFrequency,
                        rateEffectiveConvention: form.rateEffectiveConvention,
                        ratePaymentTreatment: form.ratePaymentTreatment,
                        initialFvRateAssumption: form.initialFvRateAssumption,
                        amortizationYears: form.amortizationYears,
                        termYears: form.termYears,
                        startDate: form.startDate,
                        paymentFrequency: form.paymentFrequency,
                        interestMethod: formMode === "loan" && !form.isCapitalLease ? form.interestMethod : undefined,
                        paymentTiming: form.paymentTiming,
                        graceTermMode: form.graceTermMode,
                        firstPaymentDate: form.firstPaymentDate || null,
                        semiMonthlyFirstDueDay: form.semiMonthlyFirstDueDay ?? null,
                        semiMonthlySecondDueDay: form.semiMonthlySecondDueDay ?? null,
                        ioMonths: form.ioMonths,
                        graceMonths: form.graceMonths,
                        graceInterestTreatment: form.graceInterestTreatment,
                        balloonPayment: form.balloonPayment,
                        transferOfOwnership: form.transferOfOwnership,
                        bargainPurchaseOption: form.bargainPurchaseOption,
                        leaseTermPct: form.leaseTermPct,
                        pvPctFairValue: form.pvPctFairValue,
                        fairValue: form.fairValue || null,
                        specializedAsset: form.specializedAsset,
                        assetDescription: form.assetDescription || null,
                        assetCost: form.assetCost || null,
                        assetUsefulLife: form.assetUsefulLife || null,
                        capitalLeaseRationale: form.capitalLeaseRationale || null,
                        monthlyPayment: form.monthlyPayment,
                        paymentOverride: form.paymentOverride ?? null,
                        firstPaymentAmount: form.firstPaymentAmount ?? null,
                        leaseEndingTerms: form.leaseEndingTerms ? { ...form.leaseEndingTerms } : undefined,
                        termMonths: form.termMonths,
                        isOfficeProperty: form.isOfficeProperty,
                        freeRentMonths: form.freeRentMonths,
                        rentEscalationRate: form.rentEscalationRate,
                        rentSteps: form.rentSteps.length > 0 ? form.rentSteps : null,
                        tenantImprovementAllowance: form.tenantImprovementAllowance,
                        otherInducements: form.otherInducements,
                        inducementReceivedInCash: form.inducementReceivedInCash,
                        covenantViolation: form.covenantViolation,
                                                                                                securityClauses: form.securityClauses,
                        collateralType: form.collateralType || null,
                        collateralDescription: form.collateralDescription || null,
                        collateralDepreciableCost: form.collateralDepreciableCost || null,
                        collateralLandCost: form.collateralLandCost || null,
                        collateralInServiceDate: form.collateralInServiceDate || null,
                        collateralMethod: form.collateralMethod || null,
                        collateralUsefulLifeYears: form.collateralUsefulLifeYears || null,
                        collateralDecliningRate: form.collateralDecliningRate || null,
                        collateralSalvageValue: form.collateralSalvageValue || null,
                        masterAgreementId: formMasterId,
                        predecessorAgreementId: modification.predecessorAgreementId,
                        modificationEffectiveDate: modification.modificationEffectiveDate,
                        modificationAssessment: modification.modificationAssessment,
                      },
                    });
                  } else {
                    createLoan.mutate({
                      id: fileId,
                      data: {
                        name: form.name,
                        description: form.description || undefined,
                        fileReference: form.fileReference?.trim() || null,
                        agreementNumber: form.agreementNumber?.trim() || null,
                        counterparty: form.counterparty,
                        isCapitalLease: form.isCapitalLease,
                        principal: form.principal,
                        downPayment: form.downPayment,
                        interestRate: Number(form.interestRate),
                        leaseAssessmentRate: form.leaseAssessmentRate,
                        rateType: form.rateType,
                        rateBenchmark: form.rateType === "prime_linked" ? "boc_v80691311" : null,
                        contractualPrimeName: form.contractualPrimeName,
                        benchmarkEquivalentToContractualPrime: form.benchmarkEquivalentToContractualPrime,
                        rateSpread: form.rateSpread,
                        rateResetFrequency: form.rateResetFrequency,
                        rateEffectiveConvention: form.rateEffectiveConvention,
                        ratePaymentTreatment: form.ratePaymentTreatment,
                        initialFvRateAssumption: form.initialFvRateAssumption,
                        amortizationYears: form.amortizationYears,
                        termYears: form.termYears,
                        startDate: form.startDate,
                        fiscalYearEnd: file?.fiscalYearEnd ?? form.startDate,
                        paymentFrequency: form.paymentFrequency,
                        interestMethod: formMode === "loan" && !form.isCapitalLease ? form.interestMethod : undefined,
                        paymentTiming: form.paymentTiming,
                        graceTermMode: form.graceTermMode,
                        firstPaymentDate: form.firstPaymentDate || null,
                        semiMonthlyFirstDueDay: form.semiMonthlyFirstDueDay ?? null,
                        semiMonthlySecondDueDay: form.semiMonthlySecondDueDay ?? null,
                        ioMonths: form.ioMonths,
                        graceMonths: form.graceMonths,
                        graceInterestTreatment: form.graceInterestTreatment,
                        balloonPayment: form.balloonPayment,
                        transferOfOwnership: form.transferOfOwnership,
                        bargainPurchaseOption: form.bargainPurchaseOption,
                        leaseTermPct: form.leaseTermPct,
                        pvPctFairValue: form.pvPctFairValue,
                        fairValue: form.fairValue || undefined,
                        specializedAsset: form.specializedAsset,
                        assetDescription: form.assetDescription || undefined,
                        assetCost: form.assetCost || undefined,
                        assetUsefulLife: form.assetUsefulLife || undefined,
                        capitalLeaseRationale: form.capitalLeaseRationale || undefined,
                        monthlyPayment: form.monthlyPayment,
                        paymentOverride: form.paymentOverride ?? null,
                        firstPaymentAmount: form.firstPaymentAmount ?? null,
                        leaseEndingTerms: form.leaseEndingTerms ? { ...form.leaseEndingTerms } : undefined,
                        termMonths: form.termMonths,
                        isOfficeProperty: form.isOfficeProperty,
                        freeRentMonths: form.freeRentMonths,
                        rentEscalationRate: form.rentEscalationRate,
                        rentSteps: form.rentSteps.length > 0 ? form.rentSteps : undefined,
                        tenantImprovementAllowance: form.tenantImprovementAllowance,
                        otherInducements: form.otherInducements,
                        inducementReceivedInCash: form.inducementReceivedInCash,
                        covenantViolation: form.covenantViolation,
                                                                                                securityClauses: form.securityClauses,
                        collateralType: form.collateralType || null,
                        collateralDescription: form.collateralDescription || null,
                        collateralDepreciableCost: form.collateralDepreciableCost || null,
                        collateralLandCost: form.collateralLandCost || null,
                        collateralInServiceDate: form.collateralInServiceDate || null,
                        collateralMethod: form.collateralMethod || null,
                        collateralUsefulLifeYears: form.collateralUsefulLifeYears || null,
                        collateralDecliningRate: form.collateralDecliningRate || null,
                        collateralSalvageValue: form.collateralSalvageValue || null,
                        sourceDocumentId: pendingSourceDoc?.id,
                        sourceDocumentName: pendingSourceDoc?.name,
                        masterAgreementId: formMasterId,
                        predecessorAgreementId: modification.predecessorAgreementId,
                        modificationEffectiveDate: modification.modificationEffectiveDate,
                        modificationAssessment: modification.modificationAssessment,
                        ...(confirmedImportedEvents.length > 0
                          ? {
                              initialEvents: importedEventsToInputs(confirmedImportedEvents),
                              initialEventSetReason: "Confirmed from PDF import",
                              initialEventSetSource: pendingSourceDoc?.name ?? "Imported PDF",
                            }
                          : {}),
                      },
                    });
                  }
                }
              }}
              disabled={validateLoanForm(form, formMode) !== null || !modification.valid || createLoan.isPending || updateLoan.isPending}
            >
              {editingLoanId
                ? updateLoan.isPending ? "Saving..." : form.leaseEndingTerms && form.leaseEndingTerms.status !== "reviewed" ? "Save Draft Lease" : "Save Changes"
                : createLoan.isPending ? "Creating..." : form.leaseEndingTerms && form.leaseEndingTerms.status !== "reviewed" ? "Create Draft Lease" : form.isCapitalLease ? "Create Capital Lease" : formMode === "operating_lease" ? "Create Operating Lease" : "Create Loan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ImportDocumentDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        fileId={fileId}
        onUseLoan={handleImportedLoan}
        onUseLease={handleImportedLease}
        onUseMasterAgreement={handleImportedMaster}
      />

      {/* Master Agreement create/edit dialog */}
      <Dialog
        open={masterDialogOpen}
        onOpenChange={(open) => {
          setMasterDialogOpen(open);
          if (!open) setEditingMasterId(null);
        }}
      >
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="font-display flex items-center gap-2">
              <Layers className="h-5 w-5 text-primary" />
              {editingMasterId ? "Edit Master Agreement" : "Add Master Agreement"}
            </DialogTitle>
            <DialogDescription>
              Base terms shared by all facilities under this agreement. Individual facilities
              inherit the lender and security, and can override anything on their own form.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="ma-lender">Lender *</Label>
              <CounterpartyCombobox
                value={masterForm.lender || null}
                onChange={(v) => setMasterForm((p) => ({ ...p, lender: v ?? "" }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ma-desc">Description</Label>
              <Input
                id="ma-desc"
                value={masterForm.description}
                onChange={(e) => setMasterForm((p) => ({ ...p, description: e.target.value }))}
                placeholder="e.g. Master credit agreement dated June 15, 2026"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ma-limit">Overall facility limit ($)</Label>
              <Input
                id="ma-limit"
                type="number"
                min="0"
                value={masterForm.facilityLimit}
                onChange={(e) => setMasterForm((p) => ({ ...p, facilityLimit: e.target.value }))}
                placeholder="Optional — display only"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ma-security">Shared security / collateral</Label>
              <Textarea
                id="ma-security"
                rows={3}
                value={masterForm.securityDescription}
                onChange={(e) => setMasterForm((p) => ({ ...p, securityDescription: e.target.value }))}
                placeholder="e.g. General security agreement over all present and after-acquired property; personal guarantees of the shareholders"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ma-covenants">Covenants</Label>
              <Textarea
                id="ma-covenants"
                rows={3}
                value={masterForm.covenantDescription}
                onChange={(e) => setMasterForm((p) => ({ ...p, covenantDescription: e.target.value }))}
                placeholder="e.g. Debt service coverage ratio not less than 1.25:1, tested annually"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMasterDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={saveMaster}
              disabled={!masterForm.lender.trim() || createMaster.isPending || updateMaster.isPending}
            >
              {editingMasterId
                ? updateMaster.isPending ? "Saving..." : "Save Changes"
                : createMaster.isPending ? "Creating..." : "Create Master Agreement"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteMasterOpen}
        onOpenChange={setDeleteMasterOpen}
        title="Delete master agreement?"
        description="The agreement's shared terms are removed. Its facilities are NOT deleted — they become standalone loans again."
        confirmText={deleteMaster.isPending ? "Deleting..." : "Delete"}
        onConfirm={() => {
          if (deleteMasterTarget) deleteMaster.mutate({ id: deleteMasterTarget });
        }}
      />

      <CapitalLeaseAssessment
        open={assessmentOpen}
        onOpenChange={open => { setAssessmentOpen(open); if (!open) setReviewingFormAssessment(false); }}
        initialAnswers={importedAnswers}
        initialStraightLine={importedStraightLine}
        initialStep={importedAnswers ? reviewingFormAssessment ? 6 : importedAssessmentEntryStep : undefined}
        importedNotes={importedNotes}
        importedEstimates={importedEstimates}
        onConfirm={(result) => {
          setAssessmentResult(result);
          if (result.isCapitalLease) {
            const termYears = result.answers.termMonths / 12;
            setForm(previous => ({
              ...makeBlankLoanForm(),
              ...(reviewingFormAssessment ? previous : {}),
              name: reviewingFormAssessment ? previous.name : importedLeaseMeta?.name ?? "",
              agreementNumber: reviewingFormAssessment ? previous.agreementNumber : importedLeaseMeta?.agreementNumber ?? "",
              description: reviewingFormAssessment ? previous.description : "",
              counterparty: reviewingFormAssessment ? previous.counterparty : importedLeaseMeta?.lessor ?? null,
              isCapitalLease: true,
              importedDurationMonths: !!importedLeaseMeta,
              principal: result.pvValue > 0 ? Math.min(result.pvValue, result.answers.fairValue || Infinity) : result.answers.fairValue,
              downPayment: result.answers.downPayment,
              interestRate: result.answers.interestRate,
              amortizationYears: result.answers.assetType ? Math.min(termYears, Math.max(3, Math.ceil(result.answers.economicLife))) : termYears,
              termYears: termYears,
              startDate: result.answers.leaseEndingTerms?.commencement?.confirmed ? result.answers.leaseEndingTerms.commencement.date : importedLeaseMeta?.startDate ?? "",
              paymentFrequency: "monthly",
              paymentTiming: result.answers.paymentAtBeginning ? "beginning" : "end",
              graceTermMode: "included",
              firstPaymentDate: deriveFirstPaymentDate(result.answers.leaseEndingTerms?.commencement?.confirmed ? result.answers.leaseEndingTerms.commencement.date : importedLeaseMeta?.startDate ?? "", result.answers.paymentAtBeginning ? "beginning" : "end", 0, "monthly"),
              firstPaymentDateDerived: true,
              semiMonthlyFirstDueDay: undefined,
              semiMonthlySecondDueDay: undefined,
              ioMonths: 0,
              graceMonths: 0,
              graceInterestTreatment: "capitalized",
              balloonPayment: result.answers.leaseEndingTerms?.status === "reviewed" ? lesseeEndingAmount(result.answers.leaseEndingTerms) : 0,
              leaseEndingTerms: result.answers.leaseEndingTerms,
              transferOfOwnership: result.answers.transferOfOwnership,
              bargainPurchaseOption: result.answers.bargainPurchaseOption,
              leaseTermPct: result.answers.leaseTermPct,
              pvPctFairValue: result.answers.pvPctFairValue,
              fairValue: result.answers.fairValue,
              specializedAsset: result.answers.specializedAsset,
              assetDescription: formatAssetType(result.answers.assetType) || "",
              assetCost: result.pvValue > 0 ? Math.min(result.pvValue, result.answers.fairValue) : 0,
              assetUsefulLife: result.answers.economicLife || 0,
              capitalLeaseRationale: result.rationale,
              monthlyPayment: result.answers.monthlyPayment,
              paymentOverride: result.answers.monthlyPayment,
              firstPaymentAmount: result.answers.firstPaymentAmount ?? undefined,
              leaseAssessmentRate: result.answers.interestRate,
              termMonths: result.answers.termMonths,
              isOfficeProperty: false,
              freeRentMonths: 0,
              rentEscalationRate: 0,
              rentSteps: [],
              tenantImprovementAllowance: 0,
              otherInducements: 0,
              inducementReceivedInCash: false,
              covenantViolation: false,
              fvRate: undefined,
              fvDecision: undefined,
              fvDecisionNote: "",
              securityClauses: [],
              collateralType: "equipment",
              collateralDescription: formatAssetType(result.answers.assetType) || "",
              collateralDepreciableCost: result.answers.fairValue || 0,
              collateralLandCost: 0,
              collateralInServiceDate: "",
              collateralMethod: "straight_line",
              collateralUsefulLifeYears: result.answers.economicLife || 0,
              collateralDecliningRate: 0,
              collateralSalvageValue: 0,
            }));
            setEditingLoanId(null);
            setModification({ predecessorAgreementId: null, modificationEffectiveDate: null, modificationAssessment: null, valid: true });
            setCreateOpen(true);
          } else {
            if (reviewingFormAssessment) setCreateOpen(false);
            setOperatingLeaseResult(result);
            setOperatingStartDate(result.answers.leaseEndingTerms?.commencement?.confirmed ? result.answers.leaseEndingTerms.commencement.date : importedLeaseMeta?.startDate ?? "");
            setOperatingCounterparty(importedLeaseMeta?.lessor ?? null);
            setOperatingAgreementNumber(importedLeaseMeta?.agreementNumber ?? "");
            setOperatingFileReference("");
            setModification({ predecessorAgreementId: null, modificationEffectiveDate: null, modificationAssessment: null, valid: true });
            setOperatingDialogOpen(true);
          }
        }}
      />

      {/* Operating Lease Disclosure Dialog */}
      <Dialog open={operatingDialogOpen} onOpenChange={setOperatingDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-600" />
              Operating Lease — ASPE Disclosure
            </DialogTitle>
            <DialogDescription>
              This lease does not meet any capital lease criteria. Under ASPE 3065, treat this as an operating lease. Lease payments are expensed on a straight-line basis — no asset or liability is recorded.
            </DialogDescription>
          </DialogHeader>

          {(() => {
            const r = operatingLeaseResult;
            if (!r) return null;
            const termYears = Math.ceil(r.answers.termMonths / 12);
            const annualPayment = r.answers.monthlyPayment * 12;

            // Straight-line computation
            const sl = (file && operatingStartDate)
              ? calculateOperatingLeaseAssessment(r, operatingStartDate, file.fiscalYearEnd)
              : null;
            const yearly = sl ? buildYearlyStraightLine(sl.schedule) : [];

            // Cash commitment table — group actual payments by fiscal year
            const cashByFy = new Map<number, number>();
            if (sl) {
              for (const p of sl.schedule) {
                cashByFy.set(p.fiscalYear, (cashByFy.get(p.fiscalYear) ?? 0) + p.actualPayment);
              }
            }
            const entries = Array.from(cashByFy.entries()).sort((a, b) => a[0] - b[0]);
            const yearsCash: { label: string; amount: number }[] = [];
            let thereafterCash = 0;
            for (let i = 0; i < entries.length; i++) {
              if (i < 5) {
                yearsCash.push({ label: `${entries[i][0]}`, amount: entries[i][1] });
              } else {
                thereafterCash += entries[i][1];
              }
            }
            const totalPayments = yearsCash.reduce((s, y) => s + y.amount, 0) + thereafterCash;

            return (
              <div className="space-y-6 py-4">
                <div className="p-4 rounded-lg border bg-amber-50 border-amber-200">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-5 w-5 text-amber-600" />
                    <p className="font-semibold font-display">Operating Lease</p>
                  </div>
                  <p className="text-sm text-muted-foreground mt-1">{r.rationale}</p>
                </div>

                {/* Inception Date */}
                <div className="space-y-2">
                  <Label htmlFor="op-start-date">Lease Inception Date</Label>
                  <Input
                    id="op-start-date"
                    type="date"
                    value={operatingStartDate}
                    onChange={(e) => setOperatingStartDate(e.target.value)}
                    className="w-full"
                  />
                  <p className="text-xs text-muted-foreground">
                    Required for straight-line calculations and ASPE disclosure.
                  </p>
                </div>

                {/* Counterparty (Landlord) */}
                <div className="space-y-2">
                  <Label htmlFor="op-counterparty">Landlord / Counterparty</Label>
                  <CounterpartyCombobox
                    id="op-counterparty"
                    value={operatingCounterparty}
                    onChange={setOperatingCounterparty}
                  />
                </div>

                {/* Straight-Line Expense Table */}
                {sl && (
                  <div className="space-y-3">
                    <h4 className="font-semibold text-sm">Annual Straight-Line Lease Expense — P&L</h4>
                    <div className="rounded-lg border overflow-hidden">
                      <table className="w-full text-sm">
                        <thead className="bg-muted/50">
                          <tr>
                            <th className="text-left p-2 font-medium">Fiscal Year</th>
                            <th className="text-right p-2 font-medium">Actual Cash</th>
                            <th className="text-right p-2 font-medium">SL Expense</th>
                            <th className="text-right p-2 font-medium">Difference</th>
                            <th className="text-right p-2 font-medium">Deferred Rent</th>
                          </tr>
                        </thead>
                        <tbody>
                          {yearly.map((row) => (
                            <tr key={row.fiscalYear} className="border-t">
                              <td className="p-2">{row.fiscalYear}</td>
                              <td className="p-2 text-right">{formatCurrency(row.actual)}</td>
                              <td className="p-2 text-right">{formatCurrency(row.straightLine)}</td>
                              <td className={`p-2 text-right ${row.difference > 0 ? "text-red-600" : row.difference < 0 ? "text-green-600" : ""}`}>
                                {row.difference > 0 ? "+" : ""}{formatCurrency(row.difference)}
                              </td>
                              <td className={`p-2 text-right font-medium ${row.deferredRent > 0 ? "text-red-700" : row.deferredRent < 0 ? "text-green-700" : ""}`}>
                                {row.deferredRent > 0 ? "Liability " : row.deferredRent < 0 ? "Asset " : ""}
                                {formatCurrency(Math.abs(row.deferredRent))}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                      <div className="rounded-lg border p-2 bg-muted/30">
                        <p className="text-xs text-muted-foreground">Total Lease Payments</p>
                        <p className="font-semibold">{formatCurrency(sl.totalLeasePayments)}</p>
                      </div>
                      <div className="rounded-lg border p-2 bg-muted/30">
                        <p className="text-xs text-muted-foreground">Less: Inducements</p>
                        <p className="font-semibold">{formatCurrency(sl.totalInducements)}</p>
                      </div>
                      <div className="rounded-lg border p-2 bg-primary/5 border-primary/20">
                        <p className="text-xs text-primary font-medium">Net Consideration</p>
                        <p className="font-semibold text-primary">{formatCurrency(sl.totalConsideration)}</p>
                      </div>
                      <div className="rounded-lg border p-2 bg-primary/5 border-primary/20">
                        <p className="text-xs text-primary font-medium">Monthly SL Expense</p>
                        <p className="font-semibold text-primary">{formatCurrency(sl.monthlyStraightLineExpense)}</p>
                      </div>
                    </div>
                  </div>
                )}

                {/* Originating Entries */}
                {sl && (r.straightLine) && (r.straightLine.tenantImprovementAllowance > 0 || r.straightLine.otherInducements > 0) && (
                  <div className="space-y-3">
                    <h4 className="font-semibold text-sm">Originating Journal Entries — Lease Inducements</h4>
                    {r.straightLine.tenantImprovementAllowance > 0 && (
                      <div className="rounded-lg border overflow-hidden text-sm">
                        <div className="bg-muted/40 p-2 text-xs font-medium text-muted-foreground">
                          At lease inception — Tenant Improvement Allowance
                        </div>
                        <table className="w-full">
                          <tbody>
                            <tr className="border-t">
                              <td className="p-2">Dr. Cash / Leasehold Improvements</td>
                              <td className="p-2 text-right">{formatCurrency(r.straightLine.tenantImprovementAllowance)}</td>
                            </tr>
                            <tr className="border-t">
                              <td className="p-2 pl-6">Cr. Lease Incentive Liability</td>
                              <td className="p-2 text-right">{formatCurrency(r.straightLine.tenantImprovementAllowance)}</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    )}
                    {r.straightLine.otherInducements > 0 && (
                      <div className="rounded-lg border overflow-hidden text-sm">
                        <div className="bg-muted/40 p-2 text-xs font-medium text-muted-foreground">
                          At lease inception — Other Inducements
                        </div>
                        <table className="w-full">
                          <tbody>
                            <tr className="border-t">
                              <td className="p-2">Dr. Cash</td>
                              <td className="p-2 text-right">{formatCurrency(r.straightLine.otherInducements)}</td>
                            </tr>
                            <tr className="border-t">
                              <td className="p-2 pl-6">Cr. Lease Incentive Liability</td>
                              <td className="p-2 text-right">{formatCurrency(r.straightLine.otherInducements)}</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {/* Recurring Monthly Entries */}
                {sl && (() => {
                  const cashVaries = sl.schedule.some((p) => p.actualPayment !== r.answers.monthlyPayment);
                  return (
                  <div className="space-y-3">
                    <h4 className="font-semibold text-sm">Recurring Monthly Journal Entry</h4>
                    <div className="rounded-lg border overflow-hidden text-sm">
                      <div className="bg-muted/40 p-2 text-xs font-medium text-muted-foreground">
                        {cashVaries
                          ? "Straight-line expense is the same every month; cash payments vary (first rental, free rent, steps or escalations). Use the actual payment for each month. Shown below using the base monthly rent."
                          : "Same every month over the lease term"}
                      </div>
                      <table className="w-full">
                        <tbody>
                          <tr className="border-t">
                            <td className="p-2">Dr. Rent Expense</td>
                            <td className="p-2 text-right">{formatCurrency(sl.monthlyStraightLineExpense)}</td>
                          </tr>
                          <tr className="border-t">
                            <td className="p-2 pl-6">Cr. Cash / Accounts Payable{cashVaries ? " (base rent — varies by month)" : ""}</td>
                            <td className="p-2 text-right">{formatCurrency(r.answers.monthlyPayment)}</td>
                          </tr>
                          <tr className="border-t">
                            <td className="p-2 pl-6">
                              {sl.monthlyStraightLineExpense > r.answers.monthlyPayment ? "Cr. Deferred Rent" : sl.monthlyStraightLineExpense < r.answers.monthlyPayment ? "Dr. Deferred Rent" : "Deferred Rent (no difference)"}
                            </td>
                            <td className="p-2 text-right">{formatCurrency(Math.abs(sl.monthlyStraightLineExpense - r.answers.monthlyPayment))}</td>
                          </tr>
                        </tbody>
                      </table>
                      <div className="bg-muted/50 border-t p-2 text-xs text-muted-foreground">
                        <p>
                          <strong>Note:</strong> The deferred rent balance flips from asset to liability over the lease term when cash exceeds the straight-line expense. Review the year-end balance in the table above.
                        </p>
                      </div>
                    </div>
                  </div>
                  );
                })()}

                {/* Cash Commitment Table (footnote disclosure) */}
                <div className="space-y-3">
                  <h4 className="font-semibold text-sm">Minimum Lease Payments — Next 5 Years & Thereafter (Footnote Disclosure)</h4>
                  <div className="rounded-lg border overflow-hidden">
                    <table className="w-full text-sm">
                      <thead className="bg-muted/50">
                        <tr>
                          <th className="text-left p-2 font-medium">Period</th>
                          <th className="text-right p-2 font-medium">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {yearsCash.map((y) => (
                          <tr key={y.label} className="border-t">
                            <td className="p-2">{y.label}</td>
                            <td className="p-2 text-right">{formatCurrency(y.amount)}</td>
                          </tr>
                        ))}
                        {thereafterCash > 0 && (
                          <tr className="border-t">
                            <td className="p-2">Thereafter</td>
                            <td className="p-2 text-right">{formatCurrency(thereafterCash)}</td>
                          </tr>
                        )}
                        <tr className="border-t font-semibold bg-muted/30">
                          <td className="p-2">Total Minimum Lease Payments</td>
                          <td className="p-2 text-right">{formatCurrency(totalPayments)}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="space-y-3">
                  <h4 className="font-semibold text-sm">Lease Summary</h4>
                  <div className="rounded-lg border p-3 space-y-1 text-sm">
                    <div className="flex justify-between"><span className="text-muted-foreground">Monthly Payment</span><span className="font-semibold">{formatCurrency(r.answers.monthlyPayment)}</span></div>
                    <div className="flex justify-between"><span className="text-muted-foreground">Lease Term</span><span className="font-semibold">{r.answers.termMonths} months</span></div>
                    <div className="flex justify-between"><span className="text-muted-foreground">Annual Payment</span><span className="font-semibold">{formatCurrency(annualPayment)}</span></div>
                    <div className="flex justify-between"><span className="text-muted-foreground">Asset Type</span><span className="font-semibold">{formatAssetType(r.answers.assetType) || "—"}</span></div>
                    <div className="flex justify-between"><span className="text-muted-foreground">Fair Value</span><span className="font-semibold">{formatCurrency(r.answers.fairValue)}</span></div>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="p-3 rounded-lg bg-muted/50 border text-xs text-muted-foreground space-y-1">
                    <p className="font-semibold text-foreground">Accounting Guidance</p>
                    <p><strong>Income statement:</strong> Operating lease expense must be recognized on a straight-line basis. Inducements reduce the total consideration, which is amortized evenly over the lease term.</p>
                    <p><strong>Footnote disclosure:</strong> Future minimum lease payments are shown undiscounted by fiscal year (the cash commitment table above).</p>
                  </div>
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
                    <p><strong>Why two tables?</strong> The P&L expense is the <em>straight-line</em> amount (it changes when you add TI allowances, free rent, or escalations). The footnote shows the <em>undiscounted cash</em> you contractually owe — this is required by ASPE 3065 but does NOT affect the P&L.</p>
                  </div>
                </div>
              </div>
            );
          })()}

          <AgreementNumberField value={operatingAgreementNumber} onChange={setOperatingAgreementNumber} />
          <FileReferenceField value={operatingFileReference} onChange={setOperatingFileReference} />
          {operatingLeaseResult && (
            <ModificationAssessment
              key={`operating-${modification.predecessorAgreementId ?? "none"}`}
              agreements={[...(loans ?? []), ...(priorLoans ?? [])].filter((item, index, all) => all.findIndex((other) => other.id === item.id) === index)}
              successor={{
                ...makeBlankLoanForm(),
                name: importedLeaseMeta?.name || "Operating lease",
                counterparty: operatingCounterparty,
                principal: calculateOperatingLeaseAssessment(operatingLeaseResult, operatingStartDate, file?.fiscalYearEnd ?? operatingStartDate)?.totalLeasePayments ?? 0,
                monthlyPayment: operatingLeaseResult.answers.monthlyPayment,
                firstPaymentAmount: operatingLeaseResult.answers.firstPaymentAmount ?? undefined,
                termMonths: operatingLeaseResult.answers.termMonths,
                termYears: operatingLeaseResult.answers.termMonths / 12,
                startDate: operatingStartDate,
              }}
              mode="operating_lease"
              initialPredecessorId={modification.predecessorAgreementId}
              initialEffectiveDate={modification.modificationEffectiveDate}
              initialAssessment={modification.modificationAssessment}
              onChange={setModification}
            />
          )}
          <DialogFooter className="flex-col sm:flex-row gap-2">
            <Button variant="outline" onClick={() => setOperatingDialogOpen(false)} className="gap-2">
              Close
            </Button>
            <Button
              onClick={() => {
                const r = operatingLeaseResult;
                if (!r || !file) return;
                const termYears = Math.ceil(r.answers.termMonths / 12);
                // Total cash commitment must respect rent steps and free-rent
                // months, not just first-year rent × term.
                const slPreview = calculateOperatingLeaseAssessment(r, operatingStartDate, file.fiscalYearEnd);
                const totalCommitment =
                  slPreview?.totalLeasePayments ?? r.answers.monthlyPayment * r.answers.termMonths;
                const descParts = [
                  `Operating lease${operatingCounterparty ? ` with ${operatingCounterparty}` : ""}.`,
                  `Monthly payment: ${formatCurrency(r.answers.monthlyPayment)}, Term: ${r.answers.termMonths} months.`,
                ];
                if (r.straightLine?.rentSteps?.length) descParts.push("Rent steps over the term.");
                if ((r.straightLine?.camMonthly ?? 0) > 0)
                  descParts.push(`CAM/operating costs ${formatCurrency(r.straightLine!.camMonthly)}/month (executory costs, expensed as billed).`);
                if (importedPercentageRent)
                  descParts.push(`Percentage rent: ${importedPercentageRent} Contingent rent — expensed as incurred, excluded from minimum lease payments.`);
                createLoan.mutate({
                  id: fileId,
                  data: {
                    name: `${formatAssetType(r.answers.assetType) || "Lease"} — Operating Lease`,
                    description: descParts.join(" "),
                    agreementNumber: operatingAgreementNumber.trim() || null,
                    fileReference: operatingFileReference.trim() || null,
                    counterparty: operatingCounterparty,
                    isCapitalLease: false,
                    principal: totalCommitment,
                    ...assessmentPaymentSaveValues(r.answers, false),
                    amortizationYears: termYears,
                    termYears,
                    startDate: operatingStartDate,
                    fiscalYearEnd: file.fiscalYearEnd,
                    paymentFrequency: "monthly",
                    ioMonths: 0,
                    balloonPayment: 0,
                    transferOfOwnership: r.answers.transferOfOwnership,
                    bargainPurchaseOption: r.answers.bargainPurchaseOption,
                    leaseTermPct: r.answers.leaseTermPct,
                    pvPctFairValue: r.answers.pvPctFairValue,
                    fairValue: r.answers.fairValue || undefined,
                    specializedAsset: r.answers.specializedAsset,
                    capitalLeaseRationale: r.rationale,
                    paymentTiming: r.answers.paymentAtBeginning ? "beginning" : "end",
                    assetDescription: formatAssetType(r.answers.assetType) || undefined,
                    assetUsefulLife: r.answers.economicLife || undefined,
                    termMonths: r.answers.termMonths,
                    isOfficeProperty: r.isOfficeProperty,
                    freeRentMonths: r.straightLine?.freeRentMonths ?? 0,
                    rentEscalationRate: r.straightLine?.rentEscalationRate ?? 0,
                    rentSteps: r.straightLine?.rentSteps?.length ? r.straightLine.rentSteps : undefined,
                    tenantImprovementAllowance: r.straightLine?.tenantImprovementAllowance ?? 0,
                    camMonthly: (r.straightLine?.camMonthly ?? 0) > 0 ? r.straightLine!.camMonthly : undefined,
                    otherInducements: r.straightLine?.otherInducements ?? 0,
                    inducementReceivedInCash: r.straightLine?.inducementReceivedInCash ?? false,
                    sourceDocumentId: pendingSourceDoc?.id,
                    sourceDocumentName: pendingSourceDoc?.name,
                    predecessorAgreementId: modification.predecessorAgreementId,
                    modificationEffectiveDate: modification.modificationEffectiveDate,
                    modificationAssessment: modification.modificationAssessment,
                  },
                }, { onSuccess: () => {
                  setOperatingDialogOpen(false);
                  setOperatingStartDate("");
                  setOperatingCounterparty(null);
                  setImportedPercentageRent(null);
                } });
              }}
              disabled={createLoan.isPending || !operatingStartDate || !modification.valid}
              className="gap-2"
            >
              <FileText className="h-4 w-4" />
              {createLoan.isPending ? "Saving..." : "Save to Year-End File"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="font-display">Edit Year-End File</DialogTitle>
            <DialogDescription>
              Update the fiscal year end, reference name, and materiality thresholds.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="editFileFYE">Fiscal Year End</Label>
              <Input
                id="editFileFYE"
                type="date"
                value={editFileYearEnd}
                onChange={(e) => setEditFileYearEnd(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="editFileName">Name / Reference</Label>
              <Input
                id="editFileName"
                value={editFileName}
                onChange={(e) => setEditFileName(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="editTrivial">Trivial Threshold ($)</Label>
                <Input
                  id="editTrivial"
                  type="number"
                  min={0}
                  step={0.01}
                  placeholder="e.g. 5000"
                  value={editTrivialThreshold ?? ""}
                  onChange={(e) => {
                    const v = e.target.value;
                    setEditTrivialThreshold(v === "" ? undefined : Number(v));
                  }}
                />
                <p className="text-[11px] text-muted-foreground">FV diffs below this → trivial</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="editMateriality">Materiality ($)</Label>
                <Input
                  id="editMateriality"
                  type="number"
                  min={0}
                  step={0.01}
                  placeholder="e.g. 50000"
                  value={editMateriality ?? ""}
                  onChange={(e) => {
                    const v = e.target.value;
                    setEditMateriality(v === "" ? undefined : Number(v));
                  }}
                />
                <p className="text-[11px] text-muted-foreground">FV diffs above this → material</p>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (editFileName && editFileYearEnd) {
                  updateFile.mutate({
                    id: fileId,
                    data: {
                      name: editFileName,
                      fiscalYearEnd: editFileYearEnd,
                      trivialThreshold: editTrivialThreshold,
                      materiality: editMateriality,
                    },
                  });
                }
              }}
              disabled={!editFileName || !editFileYearEnd || updateFile.isPending}
            >
              {updateFile.isPending ? "Saving..." : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Roll Forward File Dialog */}
      <Dialog open={rollForwardOpen} onOpenChange={setRollForwardOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="font-display">Roll Forward Year-End File</DialogTitle>
            <DialogDescription>
              Create the next year-end file and copy all outstanding loans. Fully paid matured items are skipped.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="rfName">File Name</Label>
              <Input
                id="rfName"
                value={rfName}
                onChange={(e) => setRfName(e.target.value)}
                placeholder="e.g. Acme Corp — 2026"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="newFYE">Next Fiscal Year End</Label>
              <Input
                id="newFYE"
                type="date"
                value={newYearEnd}
                onChange={(e) => setNewYearEnd(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="rfMateriality">Materiality (Optional)</Label>
                <div className="relative">
                  <span className="absolute left-3 top-2.5 text-muted-foreground text-sm">$</span>
                  <Input
                    id="rfMateriality"
                    type="number"
                    min="0"
                    step="0.01"
                    className="pl-6"
                    value={rfMateriality}
                    onChange={(e) => setRfMateriality(e.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="rfTrivial">Trivial Threshold (Optional)</Label>
                <div className="relative">
                  <span className="absolute left-3 top-2.5 text-muted-foreground text-sm">$</span>
                  <Input
                    id="rfTrivial"
                    type="number"
                    min="0"
                    step="0.01"
                    className="pl-6"
                    value={rfTrivialThreshold}
                    onChange={(e) => setRfTrivialThreshold(e.target.value)}
                  />
                </div>
              </div>
            </div>
            {loans && file?.fiscalYearEnd && (
              <div className="bg-muted/50 p-3 rounded-md text-sm mt-2">
                <div className="font-semibold mb-1">Items in scope:</div>
                <div className="text-muted-foreground">
                  {loans.length - maturedCount} active {loans.length - maturedCount === 1 ? 'item' : 'items'} will roll forward.
                  {maturedCount > 0 && ` ${maturedCount} matured ${maturedCount === 1 ? 'item' : 'items'} will be evaluated for payoff.`}
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRollForwardOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (newYearEnd) {
                  rollForward.mutate({
                    id: fileId,
                    data: {
                      newFiscalYearEnd: newYearEnd,
                      name: rfName || undefined,
                      materiality: rfMateriality ? Number(rfMateriality) : null,
                      trivialThreshold: rfTrivialThreshold ? Number(rfTrivialThreshold) : null,
                    },
                  });
                }
              }}
              disabled={!newYearEnd || rollForward.isPending}
            >
              {rollForward.isPending ? "Rolling..." : "Roll Forward"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onConfirm={() => {
          if (deleteTarget) deleteLoan.mutate({ id: deleteTarget });
        }}
        title="Delete Loan?"
        description="This will permanently delete this loan and its schedule. This action cannot be undone."
        confirmText="Delete"
        cancelText="Cancel"
      />
    </div>
  );
}
