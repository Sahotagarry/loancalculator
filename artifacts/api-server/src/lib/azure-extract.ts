import { verifyInterestClause } from "./import-interest-method";
import { verifyDurations } from "./import-durations";
import { INTEREST_METHODS } from "@workspace/amortization";
import { z } from "zod";
import { normalizeLeaseEnding } from "@workspace/amortization";
import { suggestLeaseCommencement } from "./import-lease-commencement";
import { proposedLeaseFairValue } from "./import-lease-fair-value";
import { addLeaseEndingSuggestion } from "./import-lease-suggestion";
import { parseImportedLeaseEnding } from "./import-lease-ending";
import { leaseSourceChecks, leaseSourceFacts, recoverLeaseReserveOperands } from "./import-lease-source-facts";
import { unresolvedLeaseEnding } from "./lease-ending";
import { UserFacingError, type AzureSettings } from "./azure-settings";
import { LEASE_USEFUL_LIFE_GUIDANCE } from "./lease-useful-life-guidance";
import { LEASE_RATE_GUIDANCE, verifyLeaseFinancingRate } from "./import-lease-rate";

const LEGACY_API_VERSION = "2024-10-21";

// ---------------------------------------------------------------------------
// Result shape returned by the AI extraction. All fields are nullable — a
// null means "not found in the document" and the UI leaves it blank/flagged.
// ---------------------------------------------------------------------------

const loanFieldsSchema = z.object({
  agreementNumber: z.string().trim().max(255).nullish().catch(null),
  termQuote: z.string().max(600).nullish().catch(null),
  amortizationQuote: z.string().max(600).nullish().catch(null),
  paymentScheduleQuote: z.string().max(600).nullish().catch(null),
  interestMethod: z.enum(INTEREST_METHODS).nullable().catch(null),
  interestMethodQuote: z.string().max(700).nullable().catch(null),
  name: z.string().nullable().catch(null),
  lender: z.string().nullable().catch(null),
  principal: z.number().nullable().catch(null),
  downPayment: z.number().nullable().catch(null),
  interestRate: z.number().nullable().catch(null),
  primeSpread: z.number().nullable().catch(null),
  statedPrimeRate: z.number().nullable().catch(null),
  amortizationYears: z.number().nullable().catch(null),
  termYears: z.number().nullable().catch(null),
  startDate: z.string().nullable().catch(null),
  paymentFrequency: z.enum(["monthly", "semi-monthly", "bi-weekly", "weekly"]).nullable().catch(null),
  paymentTiming: z.enum(["beginning", "end"]).nullable().catch(null),
  graceTermMode: z.enum(["included", "added"]).nullable().catch(null),
  firstPaymentDate: z.string().nullable().catch(null),
  semiMonthlyFirstDueDay: z.number().int().min(1).max(31).nullable().catch(null),
  semiMonthlySecondDueDay: z.number().int().min(1).max(31).nullable().catch(null),
  paymentAmount: z.number().nullable().catch(null),
  interestOnlyMonths: z.number().nullable().catch(null),
  graceMonths: z.number().nullable().catch(null),
  graceInterestTreatment: z.enum(["capitalized", "none"]).nullable().catch(null),
  balloonPayment: z.number().nullable().catch(null),
  securityDescription: z.string().nullable().catch(null),
  suggestedEvents: z
    .array(
      z.object({
        kind: z.literal("principal_prepayment"),
        effectiveDate: z.string(),
        ordering: z.enum(["before_scheduled_payment", "after_scheduled_payment"]),
        amount: z.number().positive(),
        treatment: z.enum(["keep_payment", "keep_maturity"]).nullable().catch(null),
        classification: z.enum(["ordinary", "agreement_change"]).nullable().catch(null),
        source: z.string(),
        reason: z.string(),
        requiresConfirmation: z.literal(true).catch(true),
      }),
    )
    .nullable()
    .catch(null),
});

const leaseFieldsSchema = z.object({
  agreementNumber: z.string().trim().max(255).nullish().catch(null),
  termQuote: z.string().max(600).nullish().catch(null),
  paymentScheduleQuote: z.string().max(600).nullish().catch(null),
  name: z.string().nullable().catch(null),
  lessor: z.string().nullable().catch(null),
  assetDescription: z.string().nullable().catch(null),
  assetType: z.enum(["vehicle", "equipment", "office_commercial", "other"]).nullable().catch(null),
  startDate: z.string().nullable().catch(null),
  termMonths: z.number().nullable().catch(null),
  monthlyPayment: z.number().nullable().catch(null),
  firstPaymentAmount: z.number().positive().nullable().catch(null),
  downPayment: z.number().nullable().catch(null),
  interestRate: z.number().nullable().catch(null),
  fairValue: z.number().nullable().catch(null),
  economicLifeYears: z.number().nullable().catch(null),
  buyoutAmount: z.number().nullable().catch(null),
  leaseEndingTerms: z.unknown().transform(parseImportedLeaseEnding),
  expiryDate: z.string().nullable().catch(null),
  transferOfOwnership: z.boolean().nullable().catch(null),
  bargainPurchaseOption: z.boolean().nullable().catch(null),
  specializedAsset: z.boolean().nullable().catch(null),
  paymentAtBeginning: z.boolean().nullable().catch(null),
  rentableSquareFeet: z.number().nullable().catch(null),
  rentSteps: z
    .array(
      z.object({
        fromYear: z.number(),
        toYear: z.number(),
        monthlyRent: z.number(),
        annualRatePerSquareFoot: z.number().nullable().catch(null).optional(),
      }),
    )
    .nullable()
    .catch(null),
  tenantImprovementAllowance: z.number().nullable().catch(null),
  freeRentMonths: z.number().nullable().catch(null),
  camAnnualPerSquareFoot: z.number().nullable().catch(null),
  camMonthly: z.number().nullable().catch(null),
  percentageRentNote: z.string().nullable().catch(null),
  fieldNotes: z.record(z.string(), z.string()).nullable().catch(null),
  estimates: z
    .object({
      economicLifeYears: z.number().nullable().catch(null),
      economicLifeReasoning: z.string().max(2000).nullish().catch(null),
      fairValue: z.number().nullable().catch(null),
      interestRate: z.number().nullable().catch(null),
      reasoning: z.string().nullable().catch(null),
    })
    .nullable()
    .catch(null),
});

const masterAgreementFieldsSchema = z.object({
  lender: z.string().nullable().catch(null),
  description: z.string().nullable().catch(null),
  facilityLimit: z.number().nullable().catch(null),
  securityDescription: z.string().nullable().catch(null),
  covenantDescription: z.string().nullable().catch(null),
});

export const extractionSchema = z.object({
  classification: z.enum(["loan", "lease", "master_agreement", "other"]),
  confidence: z.number().min(0).max(1).catch(0.5),
  reasoning: z.string().catch(""),
  loan: loanFieldsSchema.nullable().catch(null),
  lease: leaseFieldsSchema.nullable().catch(null),
  masterAgreement: masterAgreementFieldsSchema.nullable().catch(null),
  facilities: z.array(loanFieldsSchema).nullable().catch(null),
});

export type ExtractionResult = z.infer<typeof extractionSchema>;
export type LoanFields = z.infer<typeof loanFieldsSchema>;
export type LeaseFields = z.infer<typeof leaseFieldsSchema>;
export type MasterAgreementFields = z.infer<typeof masterAgreementFieldsSchema>;

const roundCents = (n: number): number => Math.round(n * 100) / 100;

/**
 * Recompute per-square-foot money math server-side. LLMs occasionally make
 * small arithmetic mistakes converting annual $/sf rates to monthly dollars,
 * so whenever the rentable area and the stated rates are available we redo
 * the multiplication here and overwrite the model's numbers.
 */
export function reconcileLeaseMath(lease: LeaseFields): LeaseFields {
  const sf = lease.rentableSquareFeet;
  if (sf == null || sf <= 0) return lease;

  let steps = lease.rentSteps;
  if (steps?.length) {
    steps = steps.map((s) =>
      s.annualRatePerSquareFoot != null && s.annualRatePerSquareFoot > 0
        ? { ...s, monthlyRent: roundCents((s.annualRatePerSquareFoot * sf) / 12) }
        : s,
    );
  }

  let monthlyPayment = lease.monthlyPayment;
  const firstStep = steps?.length
    ? [...steps].sort((a, b) => a.fromYear - b.fromYear)[0]
    : null;
  if (firstStep && firstStep.fromYear === 1) {
    monthlyPayment = firstStep.monthlyRent;
  }

  // When a per-square-foot rate is stated, it is the source of truth —
  // overwrite any model-computed monthly amount.
  let camMonthly = lease.camMonthly;
  if (lease.camAnnualPerSquareFoot != null && lease.camAnnualPerSquareFoot > 0) {
    camMonthly = roundCents((lease.camAnnualPerSquareFoot * sf) / 12);
  }

  return { ...lease, rentSteps: steps ?? lease.rentSteps, monthlyPayment, camMonthly };
}

const SYSTEM_PROMPT = `You are an assistant for a Canadian ASPE accounting tool. You will receive the text of a document. Classify it and extract structured data.

Classification rules:
- "loan": a loan agreement, mortgage, promissory note, term sheet, or term debt document for a SINGLE credit facility.
- "master_agreement": a master financing/credit agreement, commitment letter, or credit facility letter that establishes MULTIPLE distinct credit facilities under one umbrella (e.g. "Facility A: $2,000,000 term loan; Facility B: $500,000 equipment loan"). One facility with an operating line still counts if two or more term-debt facilities exist. A document with only ONE credit facility is a "loan", not a master agreement.
- "lease": a lease agreement (vehicle, equipment, or real property) from the lessee's perspective.
- "other": anything else (invoices, letters, financial statements, etc.).

Extraction rules — CRITICAL:
- NEVER guess or invent values. If a value is not clearly stated in the document, use null.
- Do provide your best-supported interpretation in leaseEndingTerms.suggestedTreatment when an ending obligation is not confirmed but available evidence supports a likely answer. Distinguish this inference from extracted facts: keep kind unresolved, explain the evidence and uncertainty in plain language, and leave accepted false. Do not invent amounts, dates, clauses or a purchase option.
- Do not compute values that are not stated, EXCEPT simple unit conversions (e.g. an amortization stated as "84 months" becomes amortizationYears 7), combining a stated prime rate with a stated spread (see interest rate rules), and per-square-foot math for real property leases (see office lease rules).
- Read the ENTIRE document before answering. Key terms are often buried mid-document under headings like "Repayment", "Payments", "Interest", "Security", "Guarantees", or in a schedule/appendix — do not stop after the first page.
- Dates must be in YYYY-MM-DD format. If only month/year is given, use the first of the month. If not stated, null.
- startDate is the evidenced commencement/delivery or advance date. Never substitute a signature date for delivery. For a lease with only expiry and term, leave startDate null and extract expiryDate separately; code may suggest an unconfirmed date.
- Interest rate rules:
  - interestRate is the annual percentage as a number (e.g. 6.25 for 6.25%).
  - If the rate is variable (e.g. "prime + 1.75%" or "prime plus 1.75%"), set primeSpread to the spread (1.75). If the document also states the prime rate in effect (e.g. "prime, currently 6.45%"), set statedPrimeRate to that number AND set interestRate to their sum (8.20). If the prime rate is not stated, leave interestRate and statedPrimeRate null — the app will look up prime automatically.
  - For a plain fixed rate, leave primeSpread and statedPrimeRate null.
- paymentAmount is the periodic payment. Watch for synonyms: "blended payment", "blended payments of principal and interest", "instalment", "monthly payment of $X". A stated blended/instalment amount IS the paymentAmount.
- suggestedEvents may contain clearly documented, dated lump-sum principal payments made after inception. Never include a down payment or maturity balloon. Set treatment or classification to null when the document is not explicit, and always set requiresConfirmation true; suggestions are never persisted automatically.
- For a loan or each facility, read the ordinary contractual interest clause and return interestMethod plus a short VERBATIM contiguous interestMethodQuote. Use actual_365 for actual days with a fixed 365-day divisor; actual_year for 365/366 according to each calendar year; periodic for the nominal annual rate divided by the number of payment periods; semi_annual for a nominal rate compounded semi-annually not in advance. Do not infer the method from a bank, asset type, monthly payment, "daily" alone, overdue interest, or an APR disclosure. If absent, conflicting, unsupported or unclear return null; quote any relevant ambiguous wording. Never use a loan convention for leases.
- firstPaymentDate is the explicitly stated date of the first scheduled payment. Keep it separate from startDate.
- paymentTiming is "beginning" when payments are explicitly due at the beginning of each period, or "end" when due at the end of each period. Use null when unstated.
- For semi-monthly payments, extract the two explicit calendar due days into semiMonthlyFirstDueDay and semiMonthlySecondDueDay (for example, the 1st and 15th). Do not infer days when unstated.
- All money amounts are plain numbers without currency symbols or thousands separators.
- For every loan, lease or individual facility, return termQuote and paymentScheduleQuote; for loans/facilities also return amortizationQuote. These are short verbatim contiguous quotes with the field label, value and original unit, or null. For facilities, quote only that facility's clauses. An instalment count does not by itself establish amortization. Do not copy term to amortization or vice versa. Distinguish an optional renewal from the initial committed term. The application verifies and converts durations from the document text, rather than trusting your arithmetic.
- amortizationYears / termYears may be fractional (e.g. 2.5). If stated in months, divide by 12.
- For a loan, "termYears" is the length of the committed term; "amortizationYears" is the amortization period (often longer — e.g. a 5-year term amortized over 84 months means termYears 5, amortizationYears 7). If only one is stated, set the other to null.
- Payment deferral / grace period rules — distinguish THREE different arrangements carefully:
  - If the borrower pays INTEREST ONLY (no principal) for an initial period, set interestOnlyMonths to that number of months. Look for "interest only for the first N months/years".
  - If NO payments at all are due for an initial period (a payment holiday / deferral / grace period, e.g. "no payments for the first 12 months", "payments commence 12 months after the advance"), set graceMonths to that number of months and interestOnlyMonths to null (unless a separate interest-only period follows).
  - When graceMonths is set, also set graceInterestTreatment: "capitalized" if interest accrues during the deferral and is added to the principal balance (this is the norm — assume it when the document is silent but a rate applies), or "none" if the document says the deferral is interest-free (e.g. 0% during deferral, forgivable/government loans).
  - When a grace period exists, termYears must INCLUDE it and amortizationYears must EXCLUDE it (e.g. 12-month deferral then 60 monthly payments: termYears 6, amortizationYears 5). Note the arrangement in "reasoning".
  - Set graceTermMode to "included" when the stated term includes the grace period, or "added" only when the document clearly says the grace period extends the stated repayment term. Leave null when there is no clear evidence.
- securityDescription: summarize ALL security and guarantee provisions in 1-3 sentences — general security agreements (GSA), specific charges over assets, mortgages, personal or corporate guarantees, postponements, assignments. If the document mentions any collateral or guarantee at all, this must not be null.
- For a lease, termMonths is the lease term in months.
- Office / commercial property lease rules (assetType "office_commercial"):
  - rentableSquareFeet: the rentable area of the premises in square feet, if stated (e.g. "approximately 3,200 rentable square feet").
  - Base rent is usually quoted as an ANNUAL rate per rentable square foot (e.g. "$28.00 per rentable square foot per annum"). Convert it: monthly rent = rate × rentableSquareFeet ÷ 12. Round to the cent. This conversion is REQUIRED, not guessing.
  - If base rent changes over the term (e.g. "Lease Years 1-2: $28.00/sf; Years 3-4: $30.00/sf; Year 5: $32.00/sf"), fill rentSteps: an array of { fromYear, toYear, monthlyRent, annualRatePerSquareFoot } using 1-based inclusive lease years and the CONVERTED monthly dollar amounts. ALWAYS include annualRatePerSquareFoot (the stated per-square-foot annual rate, e.g. 28.00) whenever rent is quoted per square foot — the app recomputes the exact monthly amount from it, so it must be the rate exactly as stated in the document. A single flat rent for the whole term does not need rentSteps (leave it null).
  - monthlyPayment must be the monthly rent for the FIRST lease year (the first step, converted to monthly dollars). Base rent only — exclude operating costs / additional rent / taxes.
  - camAnnualPerSquareFoot: the annual Common Area Maintenance / operating cost rate per square foot, if stated (e.g. "CAM estimated at $11.25 per square foot"). Include any other per-square-foot additional-rent charges billed with CAM (e.g. a merchants' association fee of $0.35/sf makes 11.60). If CAM is instead stated as a dollar amount per month or year, set camMonthly to the monthly dollar amount and leave camAnnualPerSquareFoot null.
  - percentageRentNote: if the lease requires percentage rent / turnover rent (e.g. "6% of Gross Sales above the Natural Breakpoint"), summarize the formula in one sentence. This is contingent rent — never include it in monthlyPayment or rentSteps. Null if no percentage rent.
  - tenantImprovementAllowance: total dollar amount the landlord contributes to the tenant's leasehold improvements. If quoted per square foot (e.g. "$25.00 per rentable square foot"), multiply by rentableSquareFeet. Look for "Tenant Improvement Allowance", "leasehold improvement allowance", "inducement", "fixturing allowance".
  - freeRentMonths: number of rent-free or "gross rent free" months at the start of the term, if stated.
  - Note the per-square-foot figures and the math you used in "reasoning" so the accountant can verify.
- Master agreement rules (classification "master_agreement"):
  - Fill "masterAgreement" with the shared base terms: lender (the bank/lender name), description (1-2 sentence summary of the arrangement), facilityLimit (the overall/aggregate commitment amount across all facilities if stated, else null), securityDescription (summarize ALL security and guarantee provisions that apply to the facilities as a whole, same rules as securityDescription for loans), covenantDescription (summarize any financial covenants — required ratios, reporting requirements — in 1-3 sentences, or null if none stated).
  - Fill "facilities" with one loan-shaped object per term-debt facility found, applying ALL the loan extraction rules to each. Use the facility's own name/label (e.g. "Facility A — Term Loan"), and set lender to the master's lender. Leave values null when the master agreement defers them to a separate term sheet.
  - EXCLUDE revolving operating lines / demand operating facilities from "facilities" (they are not term debt); mention them in "reasoning" instead.
  - Set "loan" and "lease" to null for a master agreement.
- transferOfOwnership: true only if the lease clearly transfers title to the lessee at end of term.
- bargainPurchaseOption: true only with support that exercise price is sufficiently below expected value at exercise to make exercise reasonably assured. No fixed percentage of original cost establishes this.
- specializedAsset: true only if the asset is clearly custom/specialized such that only the lessee can use it.
- paymentAtBeginning: true if payments are due at the beginning of each period, false if at end, null if not stated.
- In "reasoning", briefly explain the classification and note anything important the user should verify (2-4 sentences, plain language for an accountant).
- For a lease, also fill "fieldNotes": an object mapping each NON-NULL extracted lease field name to a short note (max ~15 words) citing where/how you found it — quote the section or clause wording (e.g. "termMonths": "Section 2.1: term of five (5) years", "monthlyPayment": "$28.00/sf × 3,200 sf ÷ 12 (Section 4.1)"). Only include fields you actually extracted. Booleans you inferred as false because nothing was stated should NOT get a note.
- For a lease, also fill "estimates": ONLY for economicLifeYears, fairValue, and interestRate that are NOT stated in the document, provide the best-supported professional ESTIMATE using the actual asset and agreement information. These are clearly labelled estimates, NOT extractions — never put them in the main lease fields. Set "reasoning" inside estimates to explain fair-value and interest-rate assumptions, and use the separate economicLifeReasoning for useful life. If you cannot estimate responsibly, use null.
${LEASE_USEFUL_LIFE_GUIDANCE}
${LEASE_RATE_GUIDANCE}

Lease rentals:
- Return firstPaymentAmount only when the agreement states a distinct first rental. It replaces the first monthly rental; it is not a separate down payment, refundable deposit or terminal amount. Keep it on the same tax and service basis as monthlyPayment. Otherwise return null.
- When the duration appears only in a monthly rental table, put the exact monthly-rental heading and all populated month ranges and amounts in paymentScheduleQuote (including trailing blank ranges where present). A contiguous schedule starting at month 1 can support a duration; a depreciation-reserve table alone cannot. Keep the rental table quote separate from the reserve table.

Lease ending terms — read all pages, schedules and operative return/sale provisions:
- Also include leaseEndingTerms: {version:1, kind, amount, basis, source, baseAmount?, percentage?, reserves?, settlementMonth, issues:[], status:"draft", taxTreatment?, suggestedTreatment?:{kind,reason,accepted:false}}.
- kind is mandatory_payment, guaranteed_residual (including return/sale shortfall borne by lessee), optional_purchase, bargain_purchase, lessor_residual, none or unresolved. Do not equate a reserve/residual with a buyout. Absence of a purchase option does NOT mean absence of a residual guarantee.
- basis is stated, percentage, reserve, sum or unsupported. For percentage supply stated baseAmount and percentage; for reserve supply stated baseAmount and reserves:[{fromMonth,toMonth,monthlyAmount}]; for a supported additive formula supply sumAmounts (documented non-negative amounts in one currency, no alternatives or duplicates). Do not calculate the ending amount for formulas; leave amount null. Code computes it. A table alone may establish value but not a guarantee; use unresolved unless operative clauses support treatment.
- A heading such as "Monthly Depreciation Reserve" is reserve evidence even if it never uses the word residual, guarantee or buyout. Extract each populated range and its monthly amount, with the stated vehicle/asset cost as baseAmount. Read the return/sale and final-settlement clauses separately: an obligation to pay the difference when net sale proceeds are below the agreed ending value supports guaranteed_residual, not a fixed purchase. If that clause is absent, retain the reserve operands with kind unresolved rather than discarding the table.
- For missing settlement wording, do not stop at "unresolved" if a useful best assessment is possible: return suggestedTreatment with a likely kind and a concise reason naming both the supporting clues and what is unconfirmed. A declining agreed-value/reserve arrangement may suggest guaranteed_residual, but is not proof. Never infer solely from a lender name or another customer's agreement; explicit contrary clauses take priority, and conflicting evidence must be explained rather than hidden. suggestedTreatment cannot be none or unresolved; omit it when operative clauses already establish kind or there is no responsible recommendation.
- source cites and briefly quotes BOTH the amount/table and operative obligation clause. Do not hardcode lenders or clause numbers. Missing appendices, conflicting clauses, incomplete documents, ambiguous units/formulas, or alternative settlements that risk double counting must be issues, not zero.
- settlementMonth is months from commencement, separate from final rental timing. Do not silently assume it when unclear. none requires documentary support and amount:0. Unknown is unresolved, not none.
- Tax treatment must distinguish recoverable, nonrecoverable, excluded and unresolved; do not infer recoverability or tax-inclusive asset value from province. Exclude documented services from financing and identify refundable deposits separately from down payments.
- Only a financing rate belongs in lease interestRate. Default, overdue and penalty rates are not financing rates. A reserve table is not a confirmed implicit rate.
- Return agreementNumber on each loan, lease and master-agreement facility: the lender-issued loan, lease, contract, agreement or facility number printed in the document. Preserve leading zeros, punctuation and letter case as a string. Do not use a vehicle VIN, serial number, invoice number, application ID, borrower/customer number, or a guessed internal ID. Use null when no unique agreement identifier is supported.
- Estimates and inferred facts must not populate stated values. Never mark extracted terms reviewed.

Respond with JSON only, matching this shape plus the lease ending fields above:
{
  "classification": "loan" | "lease" | "master_agreement" | "other",
  "confidence": number between 0 and 1,
  "reasoning": string,
  "masterAgreement": { lender, description, facilityLimit, securityDescription, covenantDescription } or null if not a master agreement,
  "facilities": [ same shape as "loan", one per facility ] or null if not a master agreement,
  "loan": { termQuote, amortizationQuote, paymentScheduleQuote, name, lender, principal, downPayment, interestRate, primeSpread, statedPrimeRate, amortizationYears, termYears, startDate, interestMethod, interestMethodQuote, paymentFrequency ("monthly"|"semi-monthly"|"bi-weekly"|"weekly"), paymentTiming ("beginning"|"end"|null), graceTermMode ("included"|"added"|null), firstPaymentDate, semiMonthlyFirstDueDay, semiMonthlySecondDueDay, paymentAmount, interestOnlyMonths, graceMonths, graceInterestTreatment ("capitalized"|"none"|null), balloonPayment, securityDescription, suggestedEvents ([{kind:"principal_prepayment",effectiveDate,ordering,amount,treatment,classification,source,reason,requiresConfirmation:true}] or null) } or null if not a loan,
  "lease": { termQuote, paymentScheduleQuote, name, lessor, assetDescription, assetType ("vehicle"|"equipment"|"office_commercial"|"other"), startDate, expiryDate, termMonths, monthlyPayment, firstPaymentAmount, downPayment, interestRate, fairValue, economicLifeYears, buyoutAmount, leaseEndingTerms: {version:1, kind, amount, basis, source, baseAmount, percentage, reserves:[{fromMonth,toMonth,monthlyAmount}], sumAmounts, settlementMonth, issues:[], status:"draft", taxTreatment, suggestedTreatment:{kind,reason,accepted:false}}, transferOfOwnership, bargainPurchaseOption, specializedAsset, paymentAtBeginning, rentableSquareFeet, rentSteps ([{fromYear, toYear, monthlyRent, annualRatePerSquareFoot}] or null), tenantImprovementAllowance, freeRentMonths, camAnnualPerSquareFoot, camMonthly, percentageRentNote, fieldNotes ({fieldName: note} or null), estimates ({economicLifeYears, economicLifeReasoning, fairValue, interestRate, reasoning} or null) } or null if not a lease.
  Include leaseEndingTerms for every lease. Omit inapplicable optional formula operands; do not emit null for arrays. Set startDate to null when only the signature date is known; expiryDate is the documented end date, not the signature date.
  "name" should be a short human label like "Truck Loan — TD Bank" based on the document.
}`;

export async function callChatCompletions(
  settings: AzureSettings,
  messages: Array<{ role: string; content: string }>,
): Promise<Response> {
  const endpoint = settings.openaiEndpoint.replace(/\/+$/, "");
  const deployment = settings.openaiDeployment;

  const basePayload = {
    messages,
    response_format: { type: "json_object" },
  };

  const attempts: Array<{ url: string; body: Record<string, unknown> }> = [
    // Modern version-free v1 endpoint (works with current GPT-5 family models).
    {
      url: `${endpoint}/openai/v1/chat/completions`,
      body: { ...basePayload, model: deployment },
    },
    // Legacy deployment-scoped endpoint for older resources/models.
    {
      url: `${endpoint}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${LEGACY_API_VERSION}`,
      body: { ...basePayload, temperature: 0 },
    },
  ];

  let lastRes: Response | null = null;
  for (const attempt of attempts) {
    let res: Response;
    try {
      res = await fetch(attempt.url, {
        method: "POST",
        headers: {
          "api-key": settings.openaiKey,
          Authorization: `Bearer ${settings.openaiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(attempt.body),
      });
    } catch {
      throw new UserFacingError(
        "Couldn't reach Azure OpenAI. Check the endpoint URL on the Settings page.",
        502,
      );
    }
    if (res.ok) return res;
    lastRes = res;
    // Only fall through to the next attempt on "endpoint/parameter not
    // recognized" style errors; auth and rate-limit errors are terminal.
    if (res.status !== 404 && res.status !== 400 && res.status !== 405) return res;
  }
  return lastRes as Response;
}

/** Ask Azure OpenAI to classify + extract fields from document text. */
export async function extractLoanOrLease(settings: AzureSettings, documentText: string): Promise<ExtractionResult> {
  // Keep the request within a safe token budget.
  // Never quietly discard operative clauses at the end of a complete agreement.
  if (documentText.length > 240_000) {
    throw new UserFacingError("This agreement is too long to analyze completely. Split it into complete related sections and review all ending clauses; no partial interpretation was saved.", 422);
  }
  const text = documentText;
  const sourceFacts = leaseSourceFacts(documentText);

  const res = await callChatCompletions(settings, [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: text + leaseSourceChecks(sourceFacts) },
  ]);

  if (res.status === 401 || res.status === 403) {
    throw new UserFacingError(
      "Azure OpenAI rejected the credentials. Check the key and endpoint on the Settings page.",
      502,
    );
  }
  if (res.status === 404) {
    throw new UserFacingError(
      "The Azure OpenAI deployment name wasn't found. Check the deployment name on the Settings page.",
      502,
    );
  }
  if (res.status === 429) {
    throw new UserFacingError("Azure OpenAI is rate-limited right now. Wait a moment and try again.", 502);
  }
  if (!res.ok) {
    throw new UserFacingError("Azure OpenAI couldn't analyze the document. Try again.", 502);
  }

  const body = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = body.choices?.[0]?.message?.content;
  if (!content) {
    throw new UserFacingError("Azure OpenAI returned an empty response. Try again.", 502);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new UserFacingError("The AI response couldn't be understood. Try again.", 502);
  }

  const validated = extractionSchema.safeParse(parsed);
  if (!validated.success) {
    throw new UserFacingError("The AI response was missing required information. Try again.", 502);
  }
  for (const agreement of [validated.data.loan, validated.data.lease, ...(validated.data.facilities ?? [])]) {
    // A provider-supplied identifier must actually occur in the source text.
    if (agreement?.agreementNumber && !documentText.replace(/\s+/g, "").includes(agreement.agreementNumber.replace(/\s+/g, ""))) {
      agreement.agreementNumber = null;
    }
  }
  for (const loan of [validated.data.loan, ...(validated.data.facilities ?? [])]) {
    if (loan) Object.assign(loan, verifyInterestClause(loan.interestMethod, loan.interestMethodQuote, documentText),
      verifyDurations(documentText, loan, loan === validated.data.loan ? "loan" : "facility"));
  }
  if (validated.data.lease) {
    const lease = validated.data.lease;
    const duration = verifyDurations(documentText, lease, "lease");
    Object.assign(lease, { termMonths: duration.termMonths, termQuote: duration.termQuote, durationWarnings: duration.durationWarnings });
    const notes = { ...lease.fieldNotes };
    const checkedRate = verifyLeaseFinancingRate(documentText, lease.interestRate);
    lease.interestRate = checkedRate.rate;
    const rateWarnings = new Set<string>();
    if (checkedRate.warning) {
      delete notes.interestRate;
      rateWarnings.add(checkedRate.warning);
    }
    // Optional ending metadata also reaches the discount-rate selector. Never
    // allow a misidentified pricing rate to bypass the main-field safeguard.
    if (lease.leaseEndingTerms) {
      for (const key of ["implicitRate", "discountRate"] as const) {
        const checked = verifyLeaseFinancingRate(documentText, lease.leaseEndingTerms[key] ?? null);
        if (checked.warning) {
          lease.leaseEndingTerms[key] = null;
          if (key === "implicitRate") delete lease.leaseEndingTerms.implicitRateBasis;
          rateWarnings.add(checked.warning);
        }
      }
    }
    validated.data.reasoning = [validated.data.reasoning, ...rateWarnings].filter(Boolean).join(" ");
    if (lease.fairValue == null) {
      const proposedValue = proposedLeaseFairValue(documentText);
      if (proposedValue) {
        lease.fairValue = proposedValue.amount;
        notes.fairValue = proposedValue.note;
      }
    }
    delete notes.termMonths;
    if (duration.termQuote) notes.termMonths = duration.termQuote;
    const proposedCommencement = suggestLeaseCommencement(documentText, lease.expiryDate, lease.termMonths);
    if (lease.startDate && (/\b(?:assum\w*|infer\w*|header|signature)\b/i.test(notes.startDate ?? "") ||
        (proposedCommencement?.date === lease.startDate && proposedCommencement.source.startsWith("Agreement date:") &&
          /\bcommence\b.{0,100}\bdeliver(?:ed|y)\b/i.test(documentText.replace(/\s+/g, " "))))) {
      lease.startDate = null;
      delete notes.startDate;
    }
    lease.fieldNotes = notes;
    const ending = recoverLeaseReserveOperands(lease.leaseEndingTerms ?? unresolvedLeaseEnding(
      "The AI did not provide usable ending clauses. The application retained any readable cost and reserve rows; confirm the ending obligation in assessment.", lease.termMonths), sourceFacts);
    ending.status = "draft";
    if (ending.suggestedTreatment) {
      ending.kind = "unresolved";
      ending.suggestedTreatment.accepted = false;
    }
    if (!lease.startDate) {
      ending.commencement = proposedCommencement ?? undefined;
    }
    lease.leaseEndingTerms = addLeaseEndingSuggestion(normalizeLeaseEnding(ending, lease.termMonths ?? 0), documentText);
  }
  return validated.data;
}
