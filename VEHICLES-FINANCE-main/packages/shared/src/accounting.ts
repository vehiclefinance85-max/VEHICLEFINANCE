import { z } from "zod";
import { formatPaise, parsePaise, type Paise } from "./finance.js";
import { blank, isRealDate, oneOf, reqStr } from "./zodHelpers.js";

/* ------------------------------ chart of accounts ------------------------------ */

export const LEDGER_NATURES = [
  { value: "asset", label: "Asset" },
  { value: "liability", label: "Liability" },
  { value: "capital", label: "Capital" },
  { value: "income", label: "Income" },
  { value: "expense", label: "Expense" },
] as const;
export type LedgerNature = (typeof LEDGER_NATURES)[number]["value"];

export const LEDGER_KINDS = [
  { value: "general", label: "General" },
  { value: "cash", label: "Cash" },
  { value: "bank", label: "Bank" },
] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number]["value"];

/** Assets and expenses normally carry a debit balance; liabilities, capital and income a credit balance. */
export const normalSide = (nature: LedgerNature): "dr" | "cr" => (nature === "asset" || nature === "expense" ? "dr" : "cr");

export const ledgerAccountSchema = z
  .object({
    code: z.preprocess((v) => (typeof v === "string" ? v.trim().toUpperCase() : v), z.string({ error: (i) => (i.input === undefined ? "Code is required" : undefined) }).regex(/^[A-Z0-9][A-Z0-9-]{0,19}$/, "Code may use letters, digits and hyphens, up to 20 characters")),
    name: reqStr("Name", 2, 100),
    nature: oneOf("Nature", LEDGER_NATURES),
    kind: oneOf("Kind", LEDGER_KINDS).default("general"),
    status: z.enum(["active", "inactive"]).default("active"),
  })
  .superRefine((d, ctx) => {
    if (d.kind !== "general" && d.nature !== "asset") ctx.addIssue({ code: "custom", path: ["kind"], message: "Cash and bank accounts must be assets" });
  });
export type LedgerAccountInput = z.input<typeof ledgerAccountSchema>;

/* ---------------------------------- vouchers ---------------------------------- */

export const VOUCHER_TYPES = [
  { value: "payment", label: "Payment Voucher", prefix: "PV" },
  { value: "receipt", label: "Receipt Voucher", prefix: "RV" },
  { value: "journal", label: "Journal Entry", prefix: "JV" },
  { value: "contra", label: "Contra Entry", prefix: "CV" },
  { value: "collection", label: "Customer Receipt", prefix: "R" },
  { value: "opening", label: "Opening Balances", prefix: "OB" },
  { value: "closing", label: "Year-end Closing", prefix: "YC" },
  { value: "disbursement", label: "Loan Disbursement", prefix: "DV" },
] as const;
export type VoucherType = (typeof VOUCHER_TYPES)[number]["value"];
/** The types a person can enter by hand; customer receipts are posted by the application. */
export const MANUAL_VOUCHER_TYPES: readonly VoucherType[] = ["payment", "receipt", "journal", "contra"];
export const voucherTypeLabel = (t: string): string => VOUCHER_TYPES.find((v) => v.value === t)?.label ?? t;

const MAX_AMOUNT = 100_000_000_000; // ₹100 crore, in paise

const amountOf = (label: string) =>
  z.preprocess(
    (v) => (typeof v === "number" ? String(v) : typeof v === "string" ? (v.trim() === "" ? undefined : v.trim().replace(/,/g, "")) : v),
    z
      .string()
      .refine((s) => parsePaise(s) !== null, `${label} must be in rupees, up to 2 decimals`)
      .transform((s) => parsePaise(s) as number)
      .refine((p) => p > 0, `${label} must be more than zero`)
      .refine((p) => p <= MAX_AMOUNT, `${label} cannot be more than ${formatPaise(MAX_AMOUNT)}`)
      .optional(),
  );

const lineSchema = z.object({
  // A missing account is reported by buildVoucherLines together with the other problems, so everything shows at once.
  accountId: z.preprocess(blank, z.string().uuid("Choose an account").optional()),
  amount: amountOf("Amount"),
  debit: amountOf("Debit"),
  credit: amountOf("Credit"),
});

export interface VoucherLine {
  accountId: string;
  debit: Paise;
  credit: Paise;
}

type VoucherShape = {
  type: "payment" | "receipt" | "journal" | "contra";
  accountId?: string | undefined;
  toAccountId?: string | undefined;
  amount?: number | undefined;
  lines: { accountId?: string | undefined; amount?: number | undefined; debit?: number | undefined; credit?: number | undefined }[];
};
type Issue = { path: (string | number)[]; message: string };

/** Turns what was entered into debit/credit lines, or says what is wrong with it. One place decides, for browser and server. */
export function buildVoucherLines(v: VoucherShape): { lines: VoucherLine[]; total: Paise; issues: Issue[] } {
  const issues: Issue[] = [];
  const lines: VoucherLine[] = [];
  const bad = (path: (string | number)[], message: string) => issues.push({ path, message });

  if (v.type === "contra") {
    if (!v.accountId) bad(["accountId"], "Choose the account the money comes from");
    if (!v.toAccountId) bad(["toAccountId"], "Choose the account the money goes to");
    if (v.accountId && v.accountId === v.toAccountId) bad(["toAccountId"], "Choose a different account");
    if (v.amount === undefined) bad(["amount"], "Amount is required");
    if (!issues.length) { lines.push({ accountId: v.toAccountId!, debit: v.amount!, credit: 0 }, { accountId: v.accountId!, debit: 0, credit: v.amount! }); }
    return { lines, total: v.amount ?? 0, issues };
  }

  v.lines.forEach((l, i) => { if (!l.accountId) bad(["lines", i, "accountId"], "Choose an account"); });

  if (v.type === "journal") {
    if (v.lines.length < 2) bad(["lines"], "A journal entry needs at least two lines");
    let dr = 0, cr = 0;
    v.lines.forEach((l, i) => {
      if (l.debit !== undefined && l.credit !== undefined) bad(["lines", i, "debit"], "Enter either a debit or a credit on a line, not both");
      else if (l.debit === undefined && l.credit === undefined) bad(["lines", i, "debit"], "Enter a debit or a credit amount");
      dr += l.debit ?? 0;
      cr += l.credit ?? 0;
      lines.push({ accountId: l.accountId ?? "", debit: l.debit ?? 0, credit: l.credit ?? 0 });
    });
    if (!issues.length && dr !== cr) bad(["lines"], `Debits (${formatPaise(dr)}) and credits (${formatPaise(cr)}) must be equal`);
    return { lines, total: dr, issues };
  }

  // Payment: money leaves one cash/bank account (credit) for the accounts listed (debit). Receipt is the mirror image.
  const label = v.type === "payment" ? "Choose the cash or bank account the money is paid from" : "Choose the cash or bank account the money is received into";
  if (!v.accountId) bad(["accountId"], label);
  if (v.lines.length < 1) bad(["lines"], "Add at least one line");
  let total = 0;
  v.lines.forEach((l, i) => {
    if (l.amount === undefined) bad(["lines", i, "amount"], "Amount is required");
    if (v.accountId && l.accountId && l.accountId === v.accountId) bad(["lines", i, "accountId"], "Choose a different account from the cash or bank account");
    total += l.amount ?? 0;
  });
  if (!issues.length) {
    const side = v.type === "payment" ? "debit" : "credit";
    for (const l of v.lines) lines.push({ accountId: l.accountId!, debit: side === "debit" ? l.amount! : 0, credit: side === "credit" ? l.amount! : 0 });
    lines.unshift({ accountId: v.accountId!, debit: v.type === "payment" ? 0 : total, credit: v.type === "payment" ? total : 0 });
  }
  return { lines, total, issues };
}

export const voucherSchema = z
  .object({
    type: z.enum(["payment", "receipt", "journal", "contra"], { error: () => "Choose a voucher type" }),
    voucherDate: z.string({ error: (i) => (i.input === undefined ? "Date is required" : undefined) }).min(1, "Date is required").regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be a valid date").refine(isRealDate, "Date must be a valid date"),
    accountId: z.preprocess(blank, z.string().uuid("Choose an account").optional()),
    toAccountId: z.preprocess(blank, z.string().uuid("Choose an account").optional()),
    amount: amountOf("Amount"),
    lines: z.array(lineSchema).max(50, "At most 50 lines").default([]),
    narration: z.preprocess(blank, z.string().trim().max(300, "Narration must be at most 300 characters").optional()),
    /** One per form, so a double click or a retry cannot post the voucher twice. */
    idempotencyKey: z.string({ error: (i) => (i.input === undefined ? "Missing request key" : undefined) }).uuid("Missing request key"),
  })
  .superRefine((d, ctx) => {
    for (const i of buildVoucherLines(d).issues) ctx.addIssue({ code: "custom", path: i.path, message: i.message });
  });
export type VoucherInput = z.input<typeof voucherSchema>;
export type VoucherParsed = z.output<typeof voucherSchema>;

/* ----------------------------------- types ----------------------------------- */

export interface LedgerAccountRow {
  id: string;
  code: string;
  name: string;
  nature: LedgerNature;
  kind: LedgerKind;
  isSystem: boolean;
  status: "active" | "inactive";
  /** Number of voucher lines posted to the account in the selected branch. */
  entries: number;
}

export interface VoucherListRow {
  id: string;
  voucherNo: string;
  voucherType: VoucherType;
  voucherDate: string;
  narration: string | null;
  total: Paise;
  status: "posted" | "reversed";
  createdByName: string | null;
}

export interface VoucherDetail extends VoucherListRow {
  branchName: string;
  receiptId: string | null;
  createdAt: string;
  reversalReason: string | null;
  reversedAt: string | null;
  reversedByName: string | null;
  lines: { seq: number; accountId: string; accountCode: string; accountName: string; debit: Paise; credit: Paise; financeAccountNo: string | null }[];
}

export interface LedgerEntry {
  date: string;
  voucherId: string;
  voucherNo: string;
  voucherType: VoucherType;
  narration: string | null;
  /** The other account(s) on the voucher, or "Various". */
  against: string;
  debit: Paise;
  credit: Paise;
  /** Running balance in the account's normal side; negative means it has gone to the opposite side. */
  balance: Paise;
}
export interface LedgerReport {
  account: { id: string; code: string; name: string; nature: LedgerNature; kind: LedgerKind };
  from: string;
  to: string;
  openingBalance: Paise;
  entries: LedgerEntry[];
  totalDebit: Paise;
  totalCredit: Paise;
  closingBalance: Paise;
  /** "dr" or "cr": the side balances are shown on (the account's normal side). */
  side: "dr" | "cr";
}

export interface TrialBalanceRow {
  accountId: string;
  code: string;
  name: string;
  nature: LedgerNature;
  /** Net balance before the period, positive = debit. */
  openingDr: Paise;
  openingCr: Paise;
  debit: Paise;
  credit: Paise;
  closingDr: Paise;
  closingCr: Paise;
}
export interface TrialBalance {
  from: string;
  to: string;
  rows: TrialBalanceRow[];
  totals: { openingDr: Paise; openingCr: Paise; debit: Paise; credit: Paise; closingDr: Paise; closingCr: Paise };
  balanced: boolean;
}

export interface DayBook {
  date: string;
  vouchers: (VoucherListRow & { lines: { accountCode: string; accountName: string; debit: Paise; credit: Paise }[] })[];
  totalDebit: Paise;
  totalCredit: Paise;
}

export interface CustomerLedgerRow {
  date: string;
  kind: "installment" | "receipt";
  ref: string;
  refId: string | null;
  accountNo: string;
  detail: string;
  debit: Paise;
  credit: Paise;
  balance: Paise;
  reversed: boolean;
}
export interface CustomerLedger {
  customer: { id: string; customerNo: string; name: string };
  asOf: string;
  rows: CustomerLedgerRow[];
  totalDemanded: Paise;
  totalReceived: Paise;
  /** Due up to today and not yet paid. */
  dueBalance: Paise;
  /** Installments falling after today. */
  notYetDue: Paise;
}

export interface OutstandingRow {
  accountId: string;
  accountNo: string;
  customerId: string;
  customerName: string;
  vehicleLabel: string;
  status: string;
  totalPayable: Paise;
  received: Paise;
  outstanding: Paise;
  overdue: Paise;
}

export interface ClosureRow {
  accountId: string;
  accountNo: string;
  customerName: string;
  vehicleLabel: string;
  financeDate: string;
  closedOn: string;
  totalPayable: Paise;
  received: Paise;
}

/* --------------------------- opening balances and year end --------------------------- */

const openingLineSchema = z.object({
  accountId: z.preprocess(blank, z.string().uuid("Choose an account").optional()),
  debit: amountOf("Debit"),
  credit: amountOf("Credit"),
});

/** The balances a branch's books start with: balance-sheet accounts only, entered as debits and credits that agree. */
export const openingBalanceSchema = z
  .object({
    date: z.string({ error: (i) => (i.input === undefined ? "Date is required" : undefined) }).regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be a valid date").refine(isRealDate, "Date must be a valid date")
      .refine((d) => d.slice(5) === "04-01", "Books start on 1 April, the first day of a financial year"),
    lines: z.array(openingLineSchema).min(1, "Add at least one line").max(100, "At most 100 lines"),
    idempotencyKey: z.string({ error: (i) => (i.input === undefined ? "Missing request key" : undefined) }).uuid("Missing request key"),
  })
  .superRefine((d, ctx) => {
    const seen = new Set<string>();
    let dr = 0, cr = 0;
    d.lines.forEach((l, i) => {
      if (!l.accountId) ctx.addIssue({ code: "custom", path: ["lines", i, "accountId"], message: "Choose an account" });
      else if (seen.has(l.accountId)) ctx.addIssue({ code: "custom", path: ["lines", i, "accountId"], message: "This account is already on another line" });
      else seen.add(l.accountId);
      if (l.debit !== undefined && l.credit !== undefined) ctx.addIssue({ code: "custom", path: ["lines", i, "debit"], message: "Enter either a debit or a credit on a line, not both" });
      else if (l.debit === undefined && l.credit === undefined) ctx.addIssue({ code: "custom", path: ["lines", i, "debit"], message: "Enter a debit or a credit amount" });
      dr += l.debit ?? 0;
      cr += l.credit ?? 0;
    });
    if (dr !== cr) ctx.addIssue({ code: "custom", path: ["lines"], message: `Debits (${formatPaise(dr)}) and credits (${formatPaise(cr)}) must be equal` });
  });
export type OpeningBalanceInput = z.input<typeof openingBalanceSchema>;
export type OpeningBalanceParsed = z.output<typeof openingBalanceSchema>;

export const closeYearSchema = z.object({ fyStart: z.coerce.number().int().min(2000).max(2100) });
export const reopenYearSchema = z.object({ fyStart: z.coerce.number().int().min(2000).max(2100), reason: reverseReason() });
function reverseReason() { return z.string().trim().min(3, "Give a reason (at least 3 characters)").max(300, "Reason must be at most 300 characters"); }

export interface OpeningBalance {
  voucher: null | {
    id: string;
    voucherNo: string;
    date: string;
    total: Paise;
    createdByName: string | null;
    lines: { accountId: string; code: string; name: string; nature: LedgerNature; debit: Paise; credit: Paise }[];
  };
}

export interface StatementRow { accountId: string; code: string; name: string; amount: Paise }
export interface ProfitLoss {
  from: string;
  to: string;
  income: StatementRow[];
  expense: StatementRow[];
  totalIncome: Paise;
  totalExpense: Paise;
  /** Income less expense; negative is a loss. */
  netProfit: Paise;
}
export interface BalanceSheet {
  asOn: string;
  assets: StatementRow[];
  liabilities: StatementRow[];
  capital: StatementRow[];
  /** Profit or loss of years not yet closed, so the sheet balances before the year-end closing is done. */
  unclosedProfit: Paise;
  totalAssets: Paise;
  totalLiabilities: Paise;
  totalCapital: Paise;
  totalLiabilitiesAndCapital: Paise;
  balanced: boolean;
}

export interface YearEndRow {
  fyStart: number;
  label: string;
  from: string;
  to: string;
  status: "closed" | "ready" | "running" | "blocked";
  /** Live for a year still open; as closed for a closed year. */
  netProfit: Paise;
  reason: string | null;
  closure: null | { closedAt: string; closedByName: string | null; voucherId: string | null; voucherNo: string | null };
  canReopen: boolean;
}
export interface YearEnd { years: YearEndRow[] }
