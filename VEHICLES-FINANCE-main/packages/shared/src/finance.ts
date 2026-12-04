import { z } from "zod";
import { blank, isRealDate, oneOf } from "./zodHelpers.js";

/* ------------------------------------------------------------------ *
 * Money is held as integer paise (1 rupee = 100 paise). Floating-point
 * rupees are never stored or summed. Interest calculations that multiply
 * large numbers go through BigInt and round half-up.
 * ------------------------------------------------------------------ */

export type Paise = number;

const MONEY_RE = /^\d{1,12}(\.\d{1,2})?$/;

/** "1234.5" -> 123450. Returns null for anything that is not a plain non-negative amount of at most 2 decimals. */
export function parsePaise(input: string | number): Paise | null {
  const s = (typeof input === "number" ? String(input) : input).trim().replace(/,/g, "");
  if (!MONEY_RE.test(s)) return null;
  const [r = "0", p = ""] = s.split(".");
  return Number(r) * 100 + Number(p.padEnd(2, "0"));
}

/** 123450 -> "1234.50" (plain decimal, for inputs and API payloads). */
export function paiseToDecimal(p: Paise): string {
  const sign = p < 0 ? "-" : "";
  const a = Math.abs(p);
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

/** Indian digit grouping: 1234567.5 -> "12,34,567.50" */
export function formatRupees(p: Paise): string {
  const sign = p < 0 ? "-" : "";
  const a = Math.abs(p);
  const whole = String(Math.floor(a / 100));
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}` : last3;
  return `${sign}${grouped}.${String(a % 100).padStart(2, "0")}`;
}

export const formatPaise = (p: Paise): string => `₹${formatRupees(p)}`;

/** round-half-up of a*b/c for non-negative integers, exact (BigInt). */
export function mulDivRound(a: number, b: number, c: number): number {
  const A = BigInt(a), B = BigInt(b), C = BigInt(c);
  return Number((2n * A * B + C) / (2n * C));
}

/**
 * The part of a payment that is interest, for an installment of `installmentAmount` that carries `interest`.
 * Interest is recognised in proportion to what has been paid, using the running total, so the shares of any sequence of
 * part-payments always add up to the installment's interest exactly once it is paid in full.
 */
export function interestShare(paidBefore: number, payment: number, interest: number, installmentAmount: number): number {
  if (interest <= 0 || installmentAmount <= 0 || payment <= 0) return 0;
  return mulDivRound(paidBefore + payment, interest, installmentAmount) - mulDivRound(paidBefore, interest, installmentAmount);
}

/** The lines of a loan-disbursement voucher, as [account, debit, credit]. Amounts are paise. */
export function disbursementLines(a: { financeAmount: number; docCharges: number; rtoCharges: number; hpCharges: number; chargesFinanced: boolean; cash: boolean }): { key: string; debit: number; credit: number }[] {
  const charges = a.docCharges + a.rtoCharges + a.hpCharges;
  const lines = [
    { key: "hp_receivable", debit: a.financeAmount + (a.chargesFinanced ? charges : 0), credit: 0 },
    { key: "bank", debit: 0, credit: a.financeAmount },
  ];
  if (!a.chargesFinanced && charges > 0) lines.push({ key: a.cash ? "cash" : "bank", debit: charges, credit: 0 });
  if (a.docCharges > 0) lines.push({ key: "doc_income", debit: 0, credit: a.docCharges });
  if (a.hpCharges > 0) lines.push({ key: "hp_charges_income", debit: 0, credit: a.hpCharges });
  if (a.rtoCharges > 0) lines.push({ key: "rto_payable", debit: 0, credit: a.rtoCharges });
  return lines;
}

/** "12.5" -> 12500 (rate in thousandths of a percent per year). Null when malformed. */
export function parseRateMilli(input: string | number): number | null {
  const s = (typeof input === "number" ? String(input) : input).trim();
  if (!/^\d{1,3}(\.\d{1,3})?$/.test(s)) return null;
  const [w = "0", f = ""] = s.split(".");
  return Number(w) * 1000 + Number(f.padEnd(3, "0"));
}

export const rateMilliToDecimal = (m: number): string => (m / 1000).toFixed(3).replace(/\.?0+$/, "") || "0";

/* ------------------------------ catalogues ------------------------------ */

export const FREQUENCIES = [
  { value: "monthly", label: "Monthly", perYear: 12 },
  { value: "fortnightly", label: "Fortnightly", perYear: 26 },
  { value: "weekly", label: "Weekly", perYear: 52 },
] as const;
export type Frequency = (typeof FREQUENCIES)[number]["value"];

export const INTEREST_METHODS = [
  {
    value: "flat",
    label: "Flat rate",
    description: "Interest = principal × rate × time, charged on the original amount for the whole term. Equal installments.",
  },
  {
    value: "reducing_balance",
    label: "Reducing balance",
    description: "Interest is charged each period on the balance still owed. Equal installments (EMI); the interest share falls over time.",
  },
] as const;
export type InterestMethod = (typeof INTEREST_METHODS)[number]["value"];

export const PAYMENT_MODES = [
  { value: "cash", label: "Cash" },
  { value: "cheque", label: "Cheque" },
  { value: "ecs_nach", label: "ECS / NACH" },
  { value: "upi", label: "UPI" },
  { value: "bank_transfer", label: "Bank transfer" },
] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number]["value"];
export const BANK_MODES: readonly string[] = ["cheque", "ecs_nach", "bank_transfer"];

export const FINANCE_STATUSES = [
  { value: "pending", label: "Pending" },
  { value: "active", label: "Active" },
  { value: "overdue", label: "Overdue" },
  { value: "closed", label: "Closed" },
  { value: "defaulted", label: "Defaulted" },
  { value: "seized", label: "Seized" },
] as const;
/** Overdue is derived (an active account with an unpaid installment past its due date), never stored. */
export type StoredFinanceStatus = "pending" | "active" | "closed" | "defaulted" | "seized";
export type FinanceStatus = StoredFinanceStatus | "overdue";
export const OPEN_STATUSES: readonly StoredFinanceStatus[] = ["pending", "active", "defaulted", "seized"];

export const FINANCE_TRANSITIONS: Record<StoredFinanceStatus, readonly StoredFinanceStatus[]> = {
  pending: ["active"],
  active: ["defaulted", "seized", "closed"],
  defaulted: ["active", "seized", "closed"],
  seized: ["active", "closed"],
  closed: [],
};
/** Moves that need a written reason. */
export const TRANSITION_NEEDS_REASON = (from: StoredFinanceStatus, to: StoredFinanceStatus): boolean =>
  to === "defaulted" || to === "seized" || (to === "active" && from !== "pending");

export const FINANCE_LIMITS = {
  minFinance: 100_000, // ₹1,000
  maxFinance: 1_000_000_000, // ₹10 crore
  maxRateMilli: 60_000, // 60%
  maxInstallments: 360,
  maxFirstInstallmentGapDays: 366,
} as const;

/* -------------------------------- dates -------------------------------- */

const toUtc = (d: string): Date => new Date(`${d}T00:00:00Z`);
const fmt = (d: Date): string => d.toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return fmt(d);
}

/** Calendar-month step from `date`, clamped to month end (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(date: string, months: number): string {
  const d = toUtc(date);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return fmt(d);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to).getTime() - toUtc(from).getTime()) / 86_400_000);
}

export function installmentDate(first: string, frequency: Frequency, index: number): string {
  if (frequency === "monthly") return addMonths(first, index);
  return addDays(first, index * (frequency === "weekly" ? 7 : 14));
}

/* ------------------------------ the engine ------------------------------ */

export interface ScheduleInput {
  /** Amount the interest is charged on, in paise. */
  principal: Paise;
  /** Annual rate in thousandths of a percent (12% = 12000). */
  rateMilli: number;
  method: InterestMethod;
  frequency: Frequency;
  count: number;
  firstDate: string;
}

export interface ScheduleRow {
  seq: number;
  dueDate: string;
  principal: Paise;
  interest: Paise;
  amount: Paise;
  /** Principal still owed after this installment. */
  balance: Paise;
}

export interface Schedule {
  rows: ScheduleRow[];
  totalInterest: Paise;
  totalPayable: Paise;
  /** Regular installment; the last one differs by a few paise because of rounding. */
  emi: Paise;
}

export const periodsPerYear = (f: Frequency): number => FREQUENCIES.find((x) => x.value === f)!.perYear;

/** Principal basis: the finance amount, plus the charges when they are financed rather than collected upfront. */
export function principalBasis(financeAmount: Paise, charges: Paise, chargesFinanced: boolean): Paise {
  return financeAmount + (chargesFinanced ? charges : 0);
}

export function generateSchedule(inp: ScheduleInput): Schedule {
  const { principal: P, rateMilli, method, frequency, count: n, firstDate } = inp;
  if (!Number.isInteger(P) || P <= 0) throw new Error("Principal must be a positive number of paise");
  if (!Number.isInteger(n) || n < 1) throw new Error("Installment count must be at least 1");
  if (!Number.isInteger(rateMilli) || rateMilli < 0) throw new Error("Rate must not be negative");
  const perYear = periodsPerYear(frequency);
  const rateDen = perYear * 100_000; // interest per period = balance * rateMilli / rateDen

  const parts: { principal: Paise; interest: Paise }[] = [];

  if (method === "flat") {
    const totalInterest = mulDivRound(P, rateMilli * n, rateDen);
    const total = P + totalInterest;
    const emi = Math.round(total / n);
    const cum = (x: number, k: number) => mulDivRound(x, k, n);
    let ok = true;
    for (let k = 1; k <= n; k++) {
      const principal = cum(P, k) - cum(P, k - 1);
      const amount = k < n ? emi : total - emi * (n - 1);
      const interest = amount - principal;
      if (interest < 0 || amount < 0) ok = false;
      parts.push({ principal, interest });
    }
    if (!ok) {
      // Tiny rates: a constant EMI can leave a negative interest share. Spread both parts proportionally instead.
      parts.length = 0;
      for (let k = 1; k <= n; k++) parts.push({ principal: cum(P, k) - cum(P, k - 1), interest: cum(totalInterest, k) - cum(totalInterest, k - 1) });
    }
  } else {
    const i = rateMilli / rateDen;
    const emi = rateMilli === 0 ? Math.round(P / n) : Math.round((P * i * Math.pow(1 + i, n)) / (Math.pow(1 + i, n) - 1));
    let balance = P;
    for (let k = 1; k <= n; k++) {
      const interest = mulDivRound(balance, rateMilli, rateDen);
      let principal: number;
      if (k === n) principal = balance;
      else principal = Math.min(Math.max(emi - interest, 0), balance);
      parts.push({ principal, interest });
      balance -= principal;
    }
  }

  let balance = P;
  let totalInterest = 0;
  const rows: ScheduleRow[] = parts.map((p, idx) => {
    balance -= p.principal;
    totalInterest += p.interest;
    return {
      seq: idx + 1,
      dueDate: installmentDate(firstDate, frequency, idx),
      principal: p.principal,
      interest: p.interest,
      amount: p.principal + p.interest,
      balance,
    };
  });
  return { rows, totalInterest, totalPayable: P + totalInterest, emi: rows[0]?.amount ?? 0 };
}

/**
 * Nominal annual rate (%) of the cash flows: the reducing-balance rate that would produce this
 * schedule. Lets a flat quote be compared with a reducing one. Assumes equal periods.
 */
export function effectiveAnnualRate(principal: Paise, rows: ScheduleRow[], frequency: Frequency): number {
  if (rows.length === 0 || principal <= 0) return 0;
  const total = rows.reduce((s, r) => s + r.amount, 0);
  if (total <= principal) return 0;
  const npv = (r: number) => rows.reduce((s, row, idx) => s + row.amount / Math.pow(1 + r, idx + 1), 0) - principal;
  let lo = 0, hi = 1;
  while (npv(hi) > 0 && hi < 1e6) hi *= 2;
  for (let k = 0; k < 200; k++) {
    const mid = (lo + hi) / 2;
    if (npv(mid) > 0) lo = mid;
    else hi = mid;
  }
  return ((lo + hi) / 2) * periodsPerYear(frequency) * 100;
}

/* ------------------------------ validation ------------------------------ */

const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const ACCOUNT_NO_RE = /^\d{9,18}$/;

/** A money amount typed as text (or a number). Output is paise. */
const money = (label: string, opts: { required?: boolean; min?: number; max?: number } = {}) => {
  const pre = (v: unknown): unknown => {
    if (typeof v === "number") return String(v);
    if (typeof v === "string") return v.trim() === "" ? (opts.required ? "" : "0") : v.trim().replace(/,/g, "");
    if (v === undefined || v === null) return opts.required ? "" : "0";
    return v;
  };
  return z.preprocess(
    pre,
    z
      .string({ error: (i) => (i.input === undefined ? `${label} is required` : undefined) })
      .min(1, `${label} is required`)
      .refine((s) => parsePaise(s) !== null, `${label} must be an amount in rupees, up to 2 decimals`)
      .transform((s) => parsePaise(s) as number)
      .refine((p) => opts.min === undefined || p >= opts.min, `${label} must be at least ${formatPaise(opts.min ?? 0)}`)
      .refine((p) => opts.max === undefined || p <= opts.max, `${label} cannot be more than ${formatPaise(opts.max ?? 0)}`),
  );
};

const uuid = (label: string) => z.string({ error: (i) => (i.input === undefined ? `${label} is required` : undefined) }).min(1, `${label} is required`).uuid(`Choose a valid ${label.toLowerCase()}`);
const optionalUuid = (label: string) => z.preprocess(blank, z.string().uuid(`Choose a valid ${label.toLowerCase()}`).optional());
const optionalText = (label: string, max: number) =>
  z.preprocess(blank, z.string().trim().max(max, `${label} must be at most ${max} characters`).optional());

const bankFields = {
  paymentMode: oneOf("Payment mode", PAYMENT_MODES),
  bankName: optionalText("Bank name", 80),
  ifsc: z.preprocess(
    (v) => (typeof v === "string" ? (v.trim() === "" ? undefined : v.replace(/\s/g, "").toUpperCase()) : v),
    z.string().regex(IFSC_RE, "IFSC must look like HDFC0001234").optional(),
  ),
  bankAccountNo: z.preprocess(
    (v) => (typeof v === "string" ? (v.trim() === "" ? undefined : v.replace(/[\s-]/g, "")) : v),
    z.string().regex(ACCOUNT_NO_RE, "Account number must be 9 to 18 digits").optional(),
  ),
  remarks: optionalText("Remarks", 500),
  financeOfficerId: optionalUuid("finance officer"),
};

const requireBankName = (d: { paymentMode: string; bankName?: string | undefined }, ctx: z.RefinementCtx) => {
  if (BANK_MODES.includes(d.paymentMode) && !d.bankName)
    ctx.addIssue({ code: "custom", path: ["bankName"], message: "Bank name is required for this payment mode" });
};

const countField = z.preprocess(
  (v) => (typeof v === "string" ? (v.trim() === "" ? undefined : Number(v)) : v),
  z
    .number({ error: (i) => (i.input === undefined ? "Number of installments is required" : "Number of installments must be a number") })
    .int("Number of installments must be a whole number")
    .min(1, "At least 1 installment is needed")
    .max(FINANCE_LIMITS.maxInstallments, `At most ${FINANCE_LIMITS.maxInstallments} installments`),
);

const rateField = z.preprocess(
  (v) => (typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : v),
  z
    .string({ error: (i) => (i.input === undefined ? "Interest rate is required" : undefined) })
    .min(1, "Interest rate is required")
    .refine((s) => parseRateMilli(s) !== null, "Interest rate must be a percentage with up to 3 decimals")
    .transform((s) => parseRateMilli(s) as number)
    .refine((m) => m <= FINANCE_LIMITS.maxRateMilli, `Interest rate cannot be more than ${FINANCE_LIMITS.maxRateMilli / 1000}%`),
);

const dateField = (label: string) =>
  z
    .string({ error: (i) => (i.input === undefined ? `${label} is required` : undefined) })
    .min(1, `${label} is required`)
    .regex(/^\d{4}-\d{2}-\d{2}$/, `${label} must be a valid date`)
    .refine(isRealDate, `${label} must be a valid date`);

/** Full set of terms for a new (pending) account. Money fields come in as text and leave as paise. */
export const financeTermsSchema = z
  .object({
    customerId: uuid("Customer"),
    vehicleId: uuid("Vehicle"),
    financeDate: dateField("Finance date"),
    initialPayment: money("Initial payment", { max: FINANCE_LIMITS.maxFinance }),
    downPayment: money("Down payment", { max: FINANCE_LIMITS.maxFinance }),
    financeAmount: money("Finance amount", { required: true, min: FINANCE_LIMITS.minFinance, max: FINANCE_LIMITS.maxFinance }),
    docCharges: money("Documentation charges", { max: FINANCE_LIMITS.maxFinance }),
    rtoCharges: money("RTO charges", { max: FINANCE_LIMITS.maxFinance }),
    hpCharges: money("HP charges", { max: FINANCE_LIMITS.maxFinance }),
    chargesFinanced: z.preprocess((v) => v === true || v === "true", z.boolean()),
    interestRate: rateField,
    interestMethod: oneOf("Interest method", INTEREST_METHODS),
    frequency: oneOf("Frequency", FREQUENCIES),
    installments: countField,
    firstInstallmentDate: dateField("First installment date"),
    ...bankFields,
  })
  .superRefine((d, ctx) => {
    requireBankName(d, ctx);
    const gap = daysBetween(d.financeDate, d.firstInstallmentDate);
    if (gap < 0) ctx.addIssue({ code: "custom", path: ["firstInstallmentDate"], message: "First installment cannot be before the finance date" });
    else if (gap > FINANCE_LIMITS.maxFirstInstallmentGapDays)
      ctx.addIssue({ code: "custom", path: ["firstInstallmentDate"], message: "First installment must be within a year of the finance date" });
  });
export type FinanceTermsInput = z.input<typeof financeTermsSchema>;
export type FinanceTerms = z.output<typeof financeTermsSchema>;

/** What may still be edited once an account has left Pending: contact/payment details only, never money or schedule. */
export const financeMetaSchema = z
  .object(bankFields)
  .strict()
  .superRefine(requireBankName);
export type FinanceMeta = z.output<typeof financeMetaSchema>;

export const statusChangeSchema = z.object({
  to: z.enum(["active", "closed", "defaulted", "seized"], { error: () => "Choose a valid status" }),
  reason: optionalText("Reason", 300),
});

/** Derives the schedule for validated terms: the one place account money is computed. */
export function scheduleForTerms(t: FinanceTerms): Schedule & { principal: Paise } {
  const principal = principalBasis(t.financeAmount, t.docCharges + t.rtoCharges + t.hpCharges, t.chargesFinanced);
  const s = generateSchedule({
    principal,
    rateMilli: t.interestRate,
    method: t.interestMethod as InterestMethod,
    frequency: t.frequency as Frequency,
    count: t.installments,
    firstDate: t.firstInstallmentDate,
  });
  return { ...s, principal };
}

/* ------------------------------- shared types ------------------------------- */

export type InstallmentState = "paid" | "partial" | "overdue" | "upcoming";

export function installmentState(row: { amount: Paise; paidAmount: Paise; dueDate: string }, today: string): InstallmentState {
  if (row.paidAmount >= row.amount) return "paid";
  if (row.dueDate < today) return "overdue";
  return row.paidAmount > 0 ? "partial" : "upcoming";
}

export interface FinanceListRow {
  id: string;
  accountNo: string;
  customerId: string;
  customerNo: string;
  customerName: string;
  vehicleId: string;
  vehicleNo: string;
  vehicleLabel: string;
  registrationNo: string | null;
  financeDate: string;
  financeAmount: Paise;
  emi: Paise;
  installmentCount: number;
  totalPayable: Paise;
  paidAmount: Paise;
  /** Total payable less what has been received. */
  outstanding: Paise;
  overdueAmount: Paise;
  overdueCount: number;
  nextDueDate: string | null;
  status: FinanceStatus;
  storedStatus: StoredFinanceStatus;
}

export interface InstallmentView {
  id: string;
  seq: number;
  dueDate: string;
  principal: Paise;
  interest: Paise;
  amount: Paise;
  paidAmount: Paise;
  state: InstallmentState;
}

export interface StatusHistoryEntry {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  reason: string | null;
  changedByName: string | null;
  changedAt: string;
}

export interface FinanceDetail extends FinanceListRow {
  branchId: string;
  initialPayment: Paise;
  downPayment: Paise;
  docCharges: Paise;
  rtoCharges: Paise;
  hpCharges: Paise;
  chargesFinanced: boolean;
  principal: Paise;
  interestRateMilli: number;
  interestMethod: string;
  frequency: Frequency;
  firstInstallmentDate: string;
  lastInstallmentDate: string;
  totalInterest: Paise;
  paymentMode: PaymentMode;
  bankName: string | null;
  bankIfsc: string | null;
  bankAccountMasked: string | null;
  remarks: string | null;
  financeOfficerId: string | null;
  financeOfficerName: string | null;
  createdAt: string;
  activatedAt: string | null;
  closedAt: string | null;
  installments: InstallmentView[];
  history: StatusHistoryEntry[];
  allowedTransitions: StoredFinanceStatus[];
}

export interface FinanceSummary {
  pending: number;
  active: number;
  overdue: number;
  defaulted: number;
  seized: number;
  closed: number;
  outstanding: Paise;
  overdueAmount: Paise;
}

export interface FinanceOfficer {
  id: string;
  fullName: string;
  role: string;
}
