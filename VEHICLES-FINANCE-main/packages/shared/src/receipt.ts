import { z } from "zod";
import { BANK_MODES, PAYMENT_MODES, formatPaise, parsePaise, type Paise } from "./finance.js";
import { blank, isRealDate, oneOf } from "./zodHelpers.js";

/* ------------------------------ allocation ------------------------------ */

export interface DueInstallment {
  id: string;
  seq: number;
  amount: Paise;
  paidAmount: Paise;
}
export interface Allocation {
  installmentId: string;
  seq: number;
  amount: Paise;
}

/**
 * Applies a receipt to the oldest unpaid installments first. A part payment leaves its installment partly paid;
 * an amount beyond the current dues runs on into later installments (an advance payment).
 * `unallocated` is whatever could not be placed because every installment is already paid.
 */
export function allocateReceipt(installments: DueInstallment[], amount: Paise): { allocations: Allocation[]; unallocated: Paise } {
  let left = amount;
  const allocations: Allocation[] = [];
  for (const i of [...installments].sort((a, b) => a.seq - b.seq)) {
    if (left <= 0) break;
    const owed = i.amount - i.paidAmount;
    if (owed <= 0) continue;
    const take = Math.min(owed, left);
    allocations.push({ installmentId: i.id, seq: i.seq, amount: take });
    left -= take;
  }
  return { allocations, unallocated: left };
}

/* ----------------------------- amount in words ----------------------------- */

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

const below100 = (n: number): string => (n < 20 ? ONES[n]! : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`);
const below1000 = (n: number): string => {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : "", r ? below100(r) : ""].filter(Boolean).join(" ");
};

/** Whole rupees in the Indian system: crore, lakh, thousand. */
export function rupeesInWords(rupees: number): string {
  if (rupees === 0) return "Zero";
  const parts: string[] = [];
  let n = rupees;
  const crore = Math.floor(n / 10_000_000);
  n %= 10_000_000;
  const lakh = Math.floor(n / 100_000);
  n %= 100_000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  if (crore) parts.push(`${rupeesInWords(crore)} Crore`);
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  if (n) parts.push(below1000(n));
  return parts.join(" ");
}

/** 1234550 -> "Rupees Twelve Thousand Three Hundred Forty Five and Fifty Paise Only" */
export function amountInWords(paise: Paise): string {
  const rupees = Math.floor(paise / 100);
  const ps = paise % 100;
  const r = `Rupees ${rupeesInWords(rupees)}`;
  return ps ? `${r} and ${below100(ps)} Paise Only` : `${r} Only`;
}

/* -------------------------------- schemas -------------------------------- */

export const RECEIPT_STATUSES = [
  { value: "posted", label: "Posted" },
  { value: "reversed", label: "Reversed" },
] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number]["value"];

/** Receipts can be taken while the account is live, including after default or seizure. */
export const RECEIPT_ACCOUNT_STATUSES = ["active", "defaulted", "seized"] as const;

const optText = (label: string, max: number) => z.preprocess(blank, z.string().trim().max(max, `${label} must be at most ${max} characters`).optional());

export const receiptSchema = z
  .object({
    accountId: z.string({ error: (i) => (i.input === undefined ? "Finance account is required" : undefined) }).min(1, "Finance account is required").uuid("Choose a valid finance account"),
    receiptDate: z.string({ error: (i) => (i.input === undefined ? "Receipt date is required" : undefined) }).min(1, "Receipt date is required").regex(/^\d{4}-\d{2}-\d{2}$/, "Receipt date must be a valid date").refine(isRealDate, "Receipt date must be a valid date"),
    amount: z.preprocess(
      (v) => (typeof v === "number" ? String(v) : typeof v === "string" ? v.trim().replace(/,/g, "") : v),
      z
        .string({ error: (i) => (i.input === undefined ? "Amount is required" : undefined) })
        .min(1, "Amount is required")
        .refine((s) => parsePaise(s) !== null, "Amount must be in rupees, up to 2 decimals")
        .transform((s) => parsePaise(s) as number)
        .refine((p) => p > 0, "Amount must be more than zero")
        .refine((p) => p <= 1_000_000_000, `Amount cannot be more than ${formatPaise(1_000_000_000)}`),
    ),
    paymentMode: oneOf("Payment mode", PAYMENT_MODES),
    bankName: optText("Bank name", 80),
    instrumentNo: optText("Cheque / reference number", 40),
    narration: optText("Narration", 200),
    collectedBy: z.preprocess(blank, z.string().uuid("Choose a valid collector").optional()),
    bookId: z.preprocess(blank, z.string().uuid("Choose a valid receipt book").optional()),
    bookReceiptNo: z.preprocess(
      (v) => (typeof v === "string" ? (v.trim() === "" ? undefined : Number(v)) : v),
      z.number({ error: () => "Book receipt number must be a number" }).int("Book receipt number must be a whole number").min(1, "Book receipt number must be at least 1").max(99_999_999).optional(),
    ),
    /** Generated once per form, so a double click or retry cannot post the same receipt twice. */
    idempotencyKey: z.string({ error: (i) => (i.input === undefined ? "Missing request key" : undefined) }).uuid("Missing request key"),
    /** Set after the user confirms that a payment looking like a duplicate is genuinely separate. */
    confirmDuplicate: z.preprocess((v) => v === true || v === "true", z.boolean()),
  })
  .superRefine((d, ctx) => {
    const add = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (d.paymentMode === "cheque" && !d.instrumentNo) add("instrumentNo", "Cheque number is required");
    if ((d.paymentMode === "upi" || d.paymentMode === "bank_transfer" || d.paymentMode === "ecs_nach") && !d.instrumentNo) add("instrumentNo", "Reference number is required for this payment mode");
    if (BANK_MODES.includes(d.paymentMode) && !d.bankName) add("bankName", "Bank name is required for this payment mode");
    if (d.bookId && d.bookReceiptNo === undefined) add("bookReceiptNo", "Enter the receipt number from the book");
    if (!d.bookId && d.bookReceiptNo !== undefined) add("bookId", "Choose the receipt book");
  });
export type ReceiptInput = z.input<typeof receiptSchema>;
export type ReceiptParsed = z.output<typeof receiptSchema>;

export const reverseSchema = z.object({
  reason: z.preprocess((v) => (typeof v === "string" ? v.trim() : v), z.string({ error: (i) => (i.input === undefined ? "Reason is required" : undefined) }).min(3, "Reason is required").max(300, "Reason must be at most 300 characters")),
});

/* --------------------------------- types --------------------------------- */

export interface ReceiptListRow {
  id: string;
  receiptNo: string;
  receiptDate: string;
  accountId: string;
  accountNo: string;
  customerId: string;
  customerName: string;
  amount: Paise;
  paymentMode: string;
  instrumentNo: string | null;
  collectedByName: string | null;
  bookLabel: string | null;
  status: ReceiptStatus;
}

export interface ReceiptDetail extends ReceiptListRow {
  branchName: string;
  branchAddress: string | null;
  branchPhone: string | null;
  customerNo: string;
  customerAddress: string;
  vehicleLabel: string;
  registrationNo: string | null;
  bankName: string | null;
  narration: string | null;
  balanceAfter: Paise;
  createdByName: string | null;
  createdAt: string;
  reversedAt: string | null;
  reversedByName: string | null;
  reversalReason: string | null;
  allocations: { seq: number; dueDate: string; amount: Paise }[];
  advance: Paise;
  inWords: string;
}

/** What one account owes right now, for the receipt entry screen. */
export interface AccountDues {
  accountId: string;
  accountNo: string;
  customerName: string;
  vehicleLabel: string;
  status: string;
  totalPayable: Paise;
  received: Paise;
  outstanding: Paise;
  overdueAmount: Paise;
  overdueCount: number;
  nextDue: { seq: number; dueDate: string; remaining: Paise } | null;
  /** Unpaid installments in order, with what is still owed on each. */
  installments: { seq: number; dueDate: string; amount: Paise; remaining: Paise; overdue: boolean }[];
}

export interface CollectionOverview {
  today: string;
  collectedToday: Paise;
  receiptsToday: number;
  dueToday: Paise;
  dueTodayCount: number;
  upcoming7: Paise;
  upcoming7Count: number;
  overdue: Paise;
  overdueCount: number;
  overdueAccounts: number;
  monthCollected: Paise;
}

export interface DueRow {
  installmentId: string;
  accountId: string;
  accountNo: string;
  customerId: string;
  customerName: string;
  mobile: string | null;
  vehicleLabel: string;
  seq: number;
  dueDate: string;
  amount: Paise;
  remaining: Paise;
  daysOverdue: number;
}

export interface DemandCollection {
  from: string;
  to: string;
  arrearsBroughtForward: Paise;
  dueInPeriod: Paise;
  totalDemand: Paise;
  collected: Paise;
  advance: Paise;
  remaining: Paise;
  /** Collected against demand as a percentage, one decimal. Null when there was no demand. */
  percentage: number | null;
  pendingInstallments: number;
  overdueAmount: Paise;
}

export interface AgentPerformance {
  userId: string;
  name: string;
  receipts: number;
  collected: Paise;
  reversed: number;
}
