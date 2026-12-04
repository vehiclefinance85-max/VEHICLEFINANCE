import {
  FINANCE_STATUSES,
  PAYMENT_MODES,
  RECOVERY_STATUSES,
  type ReportColumn,
  type ReportFilter,
  type ReportMeta,
  type ReportRow,
} from "@vfe/shared";
import { db } from "../../db/pool.js";
import { HttpError } from "../../http/errors.js";

const n = (v: string | number | null | undefined): number => Number(v ?? 0);
const label = (list: readonly { value: string; label: string }[], v: string): string => list.find((x) => x.value === v)?.label ?? v;

export interface ReportCtx {
  branchId: string | null;
  /** Branches the signed-in user may see; used only by the branch-wise report. */
  branchIds: string[];
  from: string;
  to: string;
  today: string;
  customerId?: string | undefined;
  accountId?: string | undefined;
  status?: string | undefined;
  bucket?: string | undefined;
  bookId?: string | undefined;
  mode?: string | undefined;
}
export interface RunOut { rows: ReportRow[]; columns?: ReportColumn[]; note?: string }
export interface ReportDef {
  meta: ReportMeta;
  /** False for reports that span branches. */
  needsBranch: boolean;
  run(ctx: ReportCtx): Promise<RunOut>;
}

/** Positional-parameter builder so every value reaches Postgres as a parameter, never as SQL text. */
class Q {
  vals: unknown[] = [];
  add(v: unknown): string {
    this.vals.push(v);
    return `$${this.vals.length}`;
  }
}
/** Rows come back with column names chosen in the SQL above; every use maps them into typed report cells. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const select = async (q: Q, sql: string): Promise<Record<string, any>[]> => (await db().query(sql, q.vals)).rows;

const ACCOUNT_STATUS_OPTIONS = FINANCE_STATUSES.filter((s) => s.value !== "pending" && s.value !== "overdue").map((s) => ({ value: s.value, label: s.label }));
const POSTED_REVERSED = [{ value: "posted", label: "Posted" }, { value: "reversed", label: "Reversed" }];
const fyPeriod: ReportFilter = { kind: "period", label: "Period", range: "fy" };
const asOnPeriod: ReportFilter = { kind: "period", label: "As on", range: "asOn" };
const statusOf = (v: string | undefined): string => (v === "reversed" ? "reversed" : "posted");

const col = (key: string, labelText: string, type: ReportColumn["type"] = "text", total = false): ReportColumn => (total ? { key, label: labelText, type, total } : { key, label: labelText, type });

/* ------------------------------------------------------------------ definitions */

const customerDetails: ReportDef = {
  needsBranch: true,
  meta: {
    slug: "customer-details", title: "Customer Details", group: "Customers and vehicles",
    description: "Every customer of the branch with contact details, address and the number of finance accounts held.",
    filters: [
      { kind: "customer" },
      { kind: "select", key: "status", label: "Status", allLabel: "All customers", options: [{ value: "active", label: "Active" }, { value: "inactive", label: "Inactive" }] },
    ],
    columns: [col("customerNo", "Customer no."), col("name", "Name"), col("relation", "Father / spouse"), col("type", "Type"), col("mobile", "Mobile"), col("address", "Address"), col("pin", "PIN"), col("registered", "Registered", "date"), col("accounts", "Accounts", "int", true), col("openAccounts", "Open", "int", true), col("status", "Status")],
  },
  async run(c) {
    const q = new Q();
    const where = [`c.branch_id = ${q.add(c.branchId)}`];
    if (c.status) where.push(`c.status = ${q.add(c.status)}`);
    if (c.customerId) where.push(`c.id = ${q.add(c.customerId)}`);
    const rows = await select(q, `
      SELECT c.customer_no, c.party_name, c.relation_name, initcap(replace(c.party_type, '_', ' ')) AS party_type, c.mobile,
             concat_ws(', ', nullif(c.door_no, ''), nullif(c.street, ''), nullif(c.village_town, ''), nullif(c.mandal, ''), nullif(c.district, '')) AS address,
             c.pin_code, (c.created_at AT TIME ZONE 'Asia/Kolkata')::date::text AS registered, initcap(c.status) AS status,
             (SELECT count(*) FROM finance_accounts f WHERE f.customer_id = c.id AND f.status <> 'pending') AS accounts,
             (SELECT count(*) FROM finance_accounts f WHERE f.customer_id = c.id AND f.status IN ('active','defaulted','seized')) AS open_accounts
        FROM customers c WHERE ${where.join(" AND ")} ORDER BY c.customer_no LIMIT 10001`);
    return { rows: rows.map((r) => ({ customerNo: r.customer_no, name: r.party_name, relation: r.relation_name, type: r.party_type, mobile: r.mobile, address: r.address, pin: r.pin_code, registered: r.registered, accounts: n(r.accounts), openAccounts: n(r.open_accounts), status: r.status })) };
  },
};

const monthly: ReportDef = {
  needsBranch: true,
  meta: {
    slug: "monthly-transactions", title: "Monthly Transactions", group: "Collections",
    description: "Month-by-month receipts, reversals, new finance, payments and other receipts for the branch.",
    filters: [fyPeriod],
    columns: [col("month", "Month", "month"), col("receipts", "Receipts", "int", true), col("collected", "Collected", "money", true), col("reversed", "Reversed", "money", true), col("newAccounts", "New accounts", "int", true), col("disbursed", "Finance given", "money", true), col("payments", "Payments", "money", true), col("otherReceipts", "Other receipts", "money", true)],
  },
  async run(c) {
    const q = new Q();
    const b = q.add(c.branchId), f = q.add(c.from), t = q.add(c.to);
    const inMonth = (dateCol: string): string => `${dateCol} BETWEEN greatest(m.ms, ${f}::date) AND least((m.ms + interval '1 month - 1 day')::date, ${t}::date)`;
    const rows = await select(q, `
      WITH m AS (SELECT d::date AS ms FROM generate_series(date_trunc('month', ${f}::date), date_trunc('month', ${t}::date), interval '1 month') d)
      SELECT to_char(m.ms, 'YYYY-MM') AS month,
        (SELECT count(*) FROM receipts r WHERE r.branch_id = ${b} AND r.status = 'posted' AND ${inMonth("r.receipt_date")}) AS receipts,
        (SELECT coalesce(sum(r.amount), 0) FROM receipts r WHERE r.branch_id = ${b} AND r.status = 'posted' AND ${inMonth("r.receipt_date")}) AS collected,
        (SELECT coalesce(sum(r.amount), 0) FROM receipts r WHERE r.branch_id = ${b} AND r.status = 'reversed' AND ${inMonth("r.receipt_date")}) AS reversed,
        (SELECT count(*) FROM finance_accounts a WHERE a.branch_id = ${b} AND a.status <> 'pending' AND ${inMonth("a.finance_date")}) AS new_accounts,
        (SELECT coalesce(sum(a.finance_amount), 0) FROM finance_accounts a WHERE a.branch_id = ${b} AND a.status <> 'pending' AND ${inMonth("a.finance_date")}) AS disbursed,
        (SELECT coalesce(sum(v.total), 0) FROM vouchers v WHERE v.branch_id = ${b} AND v.status = 'posted' AND v.voucher_type = 'payment' AND ${inMonth("v.voucher_date")}) AS payments,
        (SELECT coalesce(sum(v.total), 0) FROM vouchers v WHERE v.branch_id = ${b} AND v.status = 'posted' AND v.voucher_type = 'receipt' AND ${inMonth("v.voucher_date")}) AS other_receipts
      FROM m ORDER BY m.ms LIMIT 10001`);
    return { rows: rows.map((r) => ({ month: r.month, receipts: n(r.receipts), collected: n(r.collected), reversed: n(r.reversed), newAccounts: n(r.new_accounts), disbursed: n(r.disbursed), payments: n(r.payments), otherReceipts: n(r.other_receipts) })), note: "Receipts are customer collections; Other receipts are receipt vouchers. Reversed receipts are shown separately and are not in Collected." };
  },
};

const interest: ReportDef = {
  needsBranch: true,
  meta: {
    slug: "interest-calculations", title: "Interest Calculations", group: "Finance",
    description: "Contracted interest on each account, split into what has fallen due up to a date and what is still to fall due.",
    filters: [asOnPeriod, { kind: "customer" }, { kind: "account" }, { kind: "select", key: "status", label: "Account status", allLabel: "All except pending", options: ACCOUNT_STATUS_OPTIONS }],
    columns: [col("accountNo", "Account no."), col("customer", "Customer"), col("financeDate", "Finance date", "date"), col("method", "Method"), col("rate", "Rate p.a.", "percent"), col("frequency", "Frequency"), col("installments", "Installments", "int"), col("financeAmount", "Finance amount", "money", true), col("totalInterest", "Total interest", "money", true), col("dueToDate", "Interest due to date", "money", true), col("toFall", "Yet to fall due", "money", true)],
  },
  async run(c) {
    const q = new Q();
    const asOn = q.add(c.to);
    const where = [`f.branch_id = ${q.add(c.branchId)}`, `f.status <> 'pending'`, `f.finance_date <= ${asOn}::date`];
    if (c.status) where.push(`f.status = ${q.add(c.status)}`);
    if (c.customerId) where.push(`f.customer_id = ${q.add(c.customerId)}`);
    if (c.accountId) where.push(`f.id = ${q.add(c.accountId)}`);
    const rows = await select(q, `
      SELECT f.account_no, cu.party_name, f.finance_date::text AS finance_date, im.name AS method, f.interest_rate_milli / 1000.0 AS rate,
             initcap(f.frequency) AS frequency, f.installment_count, f.finance_amount, f.total_interest,
             coalesce(sum(i.interest) FILTER (WHERE i.due_date <= ${asOn}::date), 0) AS due_to_date,
             coalesce(sum(i.interest) FILTER (WHERE i.due_date >  ${asOn}::date), 0) AS to_fall
        FROM finance_accounts f
        JOIN customers cu ON cu.id = f.customer_id
        JOIN interest_methods im ON im.code = f.interest_method
        LEFT JOIN finance_installments i ON i.account_id = f.id
       WHERE ${where.join(" AND ")}
       GROUP BY f.id, cu.party_name, im.name ORDER BY f.account_no LIMIT 10001`);
    return { rows: rows.map((r) => ({ accountNo: r.account_no, customer: r.party_name, financeDate: r.finance_date, method: r.method, rate: Number(r.rate), frequency: r.frequency, installments: n(r.installment_count), financeAmount: n(r.finance_amount), totalInterest: n(r.total_interest), dueToDate: n(r.due_to_date), toFall: n(r.to_fall) })), note: "Interest is taken from each account's fixed installment schedule. Receipts are not split between interest and principal, so recovered interest is not shown." };
  },
};

const seizing: ReportDef = {
  needsBranch: true,
  meta: {
    slug: "vehicle-seizing-details", title: "Vehicle Seizing Details", group: "Finance",
    description: "Recovery cases by notice date, with the vehicle, yard movement and how each case ended.",
    filters: [fyPeriod, { kind: "customer" }, { kind: "account" }, { kind: "select", key: "status", label: "Case status", allLabel: "All statuses", options: RECOVERY_STATUSES.map((s) => ({ value: s.value, label: s.label })) }],
    columns: [col("caseNo", "Case no."), col("accountNo", "Account no."), col("customer", "Customer"), col("vehicleNo", "Vehicle no."), col("registrationNo", "Registration no."), col("noticeDate", "Notice date", "date"), col("status", "Status"), col("officer", "Recovery officer"), col("seizedDate", "Seized on", "date"), col("yard", "Yard"), col("yardIn", "Yard in", "date"), col("outstanding", "Outstanding at notice", "money", true), col("overdue", "Overdue at notice", "money", true), col("closedOn", "Closed on", "date"), col("realised", "Auction / settlement", "money", true)],
  },
  async run(c) {
    const q = new Q();
    const where = [`rc.branch_id = ${q.add(c.branchId)}`, `rc.notice_date BETWEEN ${q.add(c.from)}::date AND ${q.add(c.to)}::date`];
    if (c.status) where.push(`rc.status = ${q.add(c.status)}`);
    if (c.customerId) where.push(`f.customer_id = ${q.add(c.customerId)}`);
    if (c.accountId) where.push(`f.id = ${q.add(c.accountId)}`);
    const rows = await select(q, `
      SELECT rc.case_no, f.account_no, cu.party_name, v.vehicle_no, v.registration_no, rc.notice_date::text AS notice_date, rc.status,
             u.full_name AS officer, rc.seized_date::text AS seized_date, rc.yard_name, rc.yard_in_date::text AS yard_in,
             rc.outstanding_at_notice, rc.overdue_at_notice,
             coalesce(rc.settled_date, rc.auction_date, rc.released_date)::text AS closed_on,
             coalesce(rc.auction_amount, rc.settlement_amount) AS realised
        FROM recovery_cases rc
        JOIN finance_accounts f ON f.id = rc.account_id
        JOIN customers cu ON cu.id = f.customer_id
        JOIN vehicles v ON v.id = f.vehicle_id
        LEFT JOIN users u ON u.id = rc.recovery_officer_id
       WHERE ${where.join(" AND ")} ORDER BY rc.notice_date, rc.case_no LIMIT 10001`);
    return { rows: rows.map((r) => ({ caseNo: r.case_no, accountNo: r.account_no, customer: r.party_name, vehicleNo: r.vehicle_no, registrationNo: r.registration_no, noticeDate: r.notice_date, status: label(RECOVERY_STATUSES, String(r.status)), officer: r.officer, seizedDate: r.seized_date, yard: r.yard_name, yardIn: r.yard_in, outstanding: n(r.outstanding_at_notice), overdue: n(r.overdue_at_notice), closedOn: r.closed_on, realised: r.realised === null ? null : n(r.realised) })) };
  },
};

const BOOK_SUMMARY_COLS = [col("book", "Book"), col("description", "Description"), col("from", "From leaf", "int"), col("to", "To leaf", "int"), col("leaves", "Leaves", "int", true), col("used", "Used", "int", true), col("reversed", "Reversed", "int", true), col("skipped", "Skipped", "int", true), col("unused", "Unused", "int", true), col("lastUsed", "Last leaf used", "int"), col("status", "Book status")];
const BOOK_LEAF_COLS = [col("leaf", "Leaf no.", "int"), col("leafStatus", "Leaf status"), col("receiptNo", "Receipt no."), col("receiptDate", "Date", "date"), col("customer", "Customer"), col("accountNo", "Account no."), col("amount", "Amount (posted)", "money", true)];

const bookChecklist: ReportDef = {
  needsBranch: true,
  meta: {
    slug: "receipt-book-checklist", title: "Receipt Book Checklist", group: "Collections",
    description: "Which leaves of each receipt book are used, reversed, skipped or still unused. Choose a book for a leaf-by-leaf checklist.",
    filters: [{ kind: "select", key: "bookId", label: "Receipt book", allLabel: "All books (summary)", options: [], dynamic: "books" }],
    columns: BOOK_SUMMARY_COLS,
  },
  async run(c) {
    if (!c.bookId) {
      const q = new Q();
      const rows = await select(q, `
        SELECT b.code, b.description, b.receipt_from, b.receipt_to, b.status,
               count(r.id) FILTER (WHERE r.status = 'posted') AS used, count(r.id) FILTER (WHERE r.status = 'reversed') AS reversed,
               max(r.book_receipt_no) AS last_used
          FROM book_numbers b LEFT JOIN receipts r ON r.book_id = b.id
         WHERE b.branch_id = ${q.add(c.branchId)} GROUP BY b.id ORDER BY lower(b.code) LIMIT 10001`);
      return { columns: BOOK_SUMMARY_COLS, rows: rows.map((r) => {
        const from = n(r.receipt_from), to = n(r.receipt_to), used = n(r.used), rev = n(r.reversed), last = r.last_used === null ? null : n(r.last_used);
        const leaves = to - from + 1;
        const skipped = last === null ? 0 : last - from + 1 - used - rev;
        return { book: r.code, description: r.description, from, to, leaves, used, reversed: rev, skipped, unused: leaves - used - rev - skipped, lastUsed: last, status: r.status === "active" ? "Active" : "Inactive" };
      }), note: "Skipped leaves are unused leaves lower than the last leaf used, so a leaf that was passed over shows up here." };
    }
    const q = new Q();
    const rows = await select(q, `
      SELECT g AS leaf, r.receipt_no, r.receipt_date::text AS receipt_date, r.status, cu.party_name, f.account_no, r.amount,
             max(r.book_receipt_no) OVER () AS last_used
        FROM book_numbers b
        CROSS JOIN LATERAL generate_series(b.receipt_from, least(b.receipt_to, b.receipt_from + 10000)) g
        LEFT JOIN receipts r ON r.book_id = b.id AND r.book_receipt_no = g
        LEFT JOIN finance_accounts f ON f.id = r.account_id
        LEFT JOIN customers cu ON cu.id = r.customer_id
       WHERE b.id = ${q.add(c.bookId)} AND b.branch_id = ${q.add(c.branchId)} ORDER BY g LIMIT 10001`);
    if (rows.length === 0) throw new HttpError(404, "Receipt book not found");
    return { columns: BOOK_LEAF_COLS, rows: rows.map((r) => ({
      leaf: n(r.leaf),
      leafStatus: r.status === "posted" ? "Used" : r.status === "reversed" ? "Reversed" : r.last_used !== null && n(r.leaf) < n(r.last_used) ? "Skipped" : "Unused",
      receiptNo: r.receipt_no, receiptDate: r.receipt_date, customer: r.party_name, accountNo: r.account_no, amount: r.status === "posted" ? n(r.amount) : null,
    })) };
  },
};

const hpRegister: ReportDef = {
  needsBranch: true,
  meta: {
    slug: "hp-register", title: "HP Register", group: "Finance",
    description: "The hire-purchase agreements entered into during a period: customer, vehicle, terms and what has been recovered.",
    filters: [fyPeriod, { kind: "customer" }, { kind: "account" }, { kind: "select", key: "status", label: "Account status", allLabel: "All except pending", options: ACCOUNT_STATUS_OPTIONS }],
    columns: [col("accountNo", "Account no."), col("financeDate", "Finance date", "date"), col("customer", "Customer"), col("mobile", "Mobile"), col("vehicleNo", "Vehicle no."), col("registrationNo", "Registration no."), col("make", "Make / model"), col("engineNo", "Engine no."), col("chassisNo", "Chassis no."), col("dealer", "Dealer"), col("financeAmount", "Finance amount", "money", true), col("totalInterest", "Interest", "money", true), col("totalPayable", "Total payable", "money", true), col("emi", "Installment", "money"), col("installments", "No.", "int"), col("firstDue", "First due", "date"), col("lastDue", "Last due", "date"), col("paid", "Paid", "money", true), col("balance", "Balance", "money", true), col("status", "Status")],
  },
  async run(c) {
    const q = new Q();
    const where = [`f.branch_id = ${q.add(c.branchId)}`, `f.status <> 'pending'`, `f.finance_date BETWEEN ${q.add(c.from)}::date AND ${q.add(c.to)}::date`];
    if (c.status) where.push(`f.status = ${q.add(c.status)}`);
    if (c.customerId) where.push(`f.customer_id = ${q.add(c.customerId)}`);
    if (c.accountId) where.push(`f.id = ${q.add(c.accountId)}`);
    const rows = await select(q, `
      SELECT f.account_no, f.finance_date::text AS finance_date, cu.party_name, cu.mobile, v.vehicle_no, v.registration_no,
             concat_ws(' ', v.manufacturer, v.model) AS make, v.engine_no, v.chassis_no, d.name AS dealer,
             f.finance_amount, f.total_interest, f.total_payable, f.emi, f.installment_count,
             f.first_installment_date::text AS first_due, f.last_installment_date::text AS last_due, f.status,
             coalesce(sum(i.paid_amount), 0) AS paid
        FROM finance_accounts f
        JOIN customers cu ON cu.id = f.customer_id
        JOIN vehicles v ON v.id = f.vehicle_id
        LEFT JOIN dealers d ON d.id = v.dealer_id
        LEFT JOIN finance_installments i ON i.account_id = f.id
       WHERE ${where.join(" AND ")}
       GROUP BY f.id, cu.id, v.id, d.id ORDER BY f.finance_date, f.account_no LIMIT 10001`);
    return { rows: rows.map((r) => ({ accountNo: r.account_no, financeDate: r.finance_date, customer: r.party_name, mobile: r.mobile, vehicleNo: r.vehicle_no, registrationNo: r.registration_no, make: r.make, engineNo: r.engine_no, chassisNo: r.chassis_no, dealer: r.dealer, financeAmount: n(r.finance_amount), totalInterest: n(r.total_interest), totalPayable: n(r.total_payable), emi: n(r.emi), installments: n(r.installment_count), firstDue: r.first_due, lastDue: r.last_due, paid: n(r.paid), balance: n(r.total_payable) - n(r.paid), status: label(FINANCE_STATUSES, String(r.status)) })) };
  },
};

const branchWise: ReportDef = {
  needsBranch: false,
  meta: {
    slug: "branch-wise-report", title: "Branch-wise Report", group: "Finance", allBranches: true,
    description: "Customers, accounts, finance given, collections, outstanding and overdue for each branch you can access.",
    filters: [fyPeriod],
    columns: [col("branch", "Branch"), col("code", "Code"), col("customers", "Active customers", "int", true), col("openAccounts", "Open accounts", "int", true), col("seized", "Seized", "int", true), col("newAccounts", "New accounts", "int", true), col("disbursed", "Finance given", "money", true), col("collected", "Collected", "money", true), col("outstanding", "Outstanding", "money", true), col("overdue", "Overdue", "money", true)],
  },
  async run(c) {
    const q = new Q();
    const ids = q.add(c.branchIds), f = q.add(c.from), t = q.add(c.to), today = q.add(c.today);
    const rows = await select(q, `
      SELECT b.name, b.code,
        (SELECT count(*) FROM customers x WHERE x.branch_id = b.id AND x.status = 'active') AS customers,
        (SELECT count(*) FROM finance_accounts a WHERE a.branch_id = b.id AND a.status IN ('active','defaulted','seized')) AS open_accounts,
        (SELECT count(*) FROM finance_accounts a WHERE a.branch_id = b.id AND a.status = 'seized') AS seized,
        (SELECT count(*) FROM finance_accounts a WHERE a.branch_id = b.id AND a.status <> 'pending' AND a.finance_date BETWEEN ${f}::date AND ${t}::date) AS new_accounts,
        (SELECT coalesce(sum(a.finance_amount), 0) FROM finance_accounts a WHERE a.branch_id = b.id AND a.status <> 'pending' AND a.finance_date BETWEEN ${f}::date AND ${t}::date) AS disbursed,
        (SELECT coalesce(sum(r.amount), 0) FROM receipts r WHERE r.branch_id = b.id AND r.status = 'posted' AND r.receipt_date BETWEEN ${f}::date AND ${t}::date) AS collected,
        (SELECT coalesce(sum(i.amount - i.paid_amount), 0) FROM finance_installments i JOIN finance_accounts a ON a.id = i.account_id WHERE a.branch_id = b.id AND a.status IN ('active','defaulted','seized')) AS outstanding,
        (SELECT coalesce(sum(i.amount - i.paid_amount), 0) FROM finance_installments i JOIN finance_accounts a ON a.id = i.account_id WHERE a.branch_id = b.id AND a.status IN ('active','defaulted','seized') AND i.due_date < ${today}::date AND i.paid_amount < i.amount) AS overdue
      FROM branches b WHERE b.id = ANY(${ids}::uuid[]) ORDER BY b.name LIMIT 10001`);
    return { rows: rows.map((r) => ({ branch: r.name, code: r.code, customers: n(r.customers), openAccounts: n(r.open_accounts), seized: n(r.seized), newAccounts: n(r.new_accounts), disbursed: n(r.disbursed), collected: n(r.collected), outstanding: n(r.outstanding), overdue: n(r.overdue) })), note: "Customers, open accounts, outstanding and overdue are as on today; finance given and collected are for the period." };
  },
};

const payBook: ReportDef = {
  needsBranch: true,
  meta: {
    slug: "pay-book", title: "Pay Book", group: "Accounts",
    description: "Payment vouchers in date order: what was paid, from which cash or bank account, and the amount.",
    filters: [fyPeriod, { kind: "select", key: "status", label: "Vouchers", options: POSTED_REVERSED }],
    columns: [col("voucherNo", "Voucher no."), col("date", "Date", "date"), col("paidFor", "Paid for (debit)"), col("paidFrom", "Paid from (credit)"), col("narration", "Narration"), col("amount", "Amount", "money", true)],
  },
  async run(c) {
    const q = new Q();
    const where = [`v.branch_id = ${q.add(c.branchId)}`, `v.voucher_type = 'payment'`, `v.status = ${q.add(statusOf(c.status))}`, `v.voucher_date BETWEEN ${q.add(c.from)}::date AND ${q.add(c.to)}::date`];
    const side = (s: "debit" | "credit"): string => `(SELECT string_agg(DISTINCT la.name, ', ' ORDER BY la.name) FROM voucher_lines l JOIN ledger_accounts la ON la.id = l.account_id WHERE l.voucher_id = v.id AND l.${s} > 0)`;
    const rows = await select(q, `
      SELECT v.voucher_no, v.voucher_date::text AS voucher_date, ${side("debit")} AS paid_for, ${side("credit")} AS paid_from, v.narration, v.total
        FROM vouchers v WHERE ${where.join(" AND ")} ORDER BY v.voucher_date, v.voucher_no LIMIT 10001`);
    return { rows: rows.map((r) => ({ voucherNo: r.voucher_no, date: r.voucher_date, paidFor: r.paid_for, paidFrom: r.paid_from, narration: r.narration, amount: n(r.total) })) };
  },
};

const collectionDetails: ReportDef = {
  needsBranch: true,
  meta: {
    slug: "collection-details", title: "Collection Details", group: "Collections",
    description: "Every customer receipt in the period with account, mode, instrument, receipt book leaf and who collected it.",
    filters: [fyPeriod, { kind: "customer" }, { kind: "account" }, { kind: "select", key: "mode", label: "Payment mode", allLabel: "All modes", options: PAYMENT_MODES.map((m) => ({ value: m.value, label: m.label })) }, { kind: "select", key: "status", label: "Receipts", options: POSTED_REVERSED }],
    columns: [col("receiptNo", "Receipt no."), col("date", "Date", "date"), col("customer", "Customer"), col("accountNo", "Account no."), col("mode", "Mode"), col("instrument", "Instrument no."), col("leaf", "Book / leaf"), col("collectedBy", "Collected by"), col("amount", "Amount", "money", true), col("balanceAfter", "Balance after", "money")],
  },
  async run(c) {
    const q = new Q();
    const where = [`r.branch_id = ${q.add(c.branchId)}`, `r.status = ${q.add(statusOf(c.status))}`, `r.receipt_date BETWEEN ${q.add(c.from)}::date AND ${q.add(c.to)}::date`];
    if (c.mode) where.push(`r.payment_mode = ${q.add(c.mode)}`);
    if (c.customerId) where.push(`r.customer_id = ${q.add(c.customerId)}`);
    if (c.accountId) where.push(`r.account_id = ${q.add(c.accountId)}`);
    const rows = await select(q, `
      SELECT r.receipt_no, r.receipt_date::text AS receipt_date, cu.party_name, f.account_no, r.payment_mode, r.instrument_no,
             CASE WHEN r.book_id IS NULL THEN NULL ELSE bk.code || ' / ' || r.book_receipt_no END AS leaf,
             u.full_name AS collected_by, r.amount, r.balance_after
        FROM receipts r
        JOIN customers cu ON cu.id = r.customer_id
        JOIN finance_accounts f ON f.id = r.account_id
        JOIN users u ON u.id = r.collected_by
        LEFT JOIN book_numbers bk ON bk.id = r.book_id
       WHERE ${where.join(" AND ")} ORDER BY r.receipt_date, r.receipt_no LIMIT 10001`);
    return { rows: rows.map((r) => ({ receiptNo: r.receipt_no, date: r.receipt_date, customer: r.party_name, accountNo: r.account_no, mode: label(PAYMENT_MODES, String(r.payment_mode)), instrument: r.instrument_no, leaf: r.leaf, collectedBy: r.collected_by, amount: n(r.amount), balanceAfter: n(r.balance_after) })) };
  },
};

const BUCKETS = [
  { value: "1-30", label: "1 to 30 days", lo: 1, hi: 30 },
  { value: "31-60", label: "31 to 60 days", lo: 31, hi: 60 },
  { value: "61-90", label: "61 to 90 days", lo: 61, hi: 90 },
  { value: "90+", label: "Over 90 days", lo: 91, hi: 100000 },
];
const overdue: ReportDef = {
  needsBranch: true,
  meta: {
    slug: "overdue-report", title: "Overdue Report", group: "Collections",
    description: "Accounts with installments past their due date, with the amount overdue, how long and when the customer last paid.",
    filters: [asOnPeriod, { kind: "customer" }, { kind: "account" }, { kind: "select", key: "bucket", label: "Age of oldest due", allLabel: "Any age", options: BUCKETS.map((b) => ({ value: b.value, label: b.label })) }],
    columns: [col("accountNo", "Account no."), col("customer", "Customer"), col("mobile", "Mobile"), col("vehicleNo", "Vehicle no."), col("status", "Status"), col("count", "Installments overdue", "int", true), col("overdue", "Overdue", "money", true), col("oldest", "Oldest due", "date"), col("days", "Days overdue", "int"), col("outstanding", "Total outstanding", "money", true), col("lastReceipt", "Last receipt", "date")],
  },
  async run(c) {
    const q = new Q();
    const asOn = q.add(c.to);
    const where = [`f.branch_id = ${q.add(c.branchId)}`, `f.status IN ('active','defaulted','seized')`];
    if (c.customerId) where.push(`f.customer_id = ${q.add(c.customerId)}`);
    if (c.accountId) where.push(`f.id = ${q.add(c.accountId)}`);
    const b = BUCKETS.find((x) => x.value === c.bucket);
    const having = b ? `HAVING (${asOn}::date - min(i.due_date)) BETWEEN ${b.lo} AND ${b.hi}` : "";
    const rows = await select(q, `
      SELECT f.account_no, cu.party_name, cu.mobile, v.vehicle_no, f.status,
             count(*) AS cnt, sum(i.amount - i.paid_amount) AS overdue, min(i.due_date)::text AS oldest, (${asOn}::date - min(i.due_date)) AS days,
             (SELECT sum(x.amount - x.paid_amount) FROM finance_installments x WHERE x.account_id = f.id) AS outstanding,
             (SELECT max(r.receipt_date)::text FROM receipts r WHERE r.account_id = f.id AND r.status = 'posted') AS last_receipt
        FROM finance_accounts f
        JOIN customers cu ON cu.id = f.customer_id
        JOIN vehicles v ON v.id = f.vehicle_id
        JOIN finance_installments i ON i.account_id = f.id AND i.due_date < ${asOn}::date AND i.paid_amount < i.amount
       WHERE ${where.join(" AND ")}
       GROUP BY f.id, cu.id, v.id ${having} ORDER BY min(i.due_date), f.account_no LIMIT 10001`);
    return { rows: rows.map((r) => ({ accountNo: r.account_no, customer: r.party_name, mobile: r.mobile, vehicleNo: r.vehicle_no, status: label(FINANCE_STATUSES, String(r.status)), count: n(r.cnt), overdue: n(r.overdue), oldest: r.oldest, days: n(r.days), outstanding: n(r.outstanding), lastReceipt: r.last_receipt })), note: "Instalments are counted as unpaid if they are unpaid now; payments received after the as-on date are not rolled back." };
  },
};

export const REPORT_DEFS: ReportDef[] = [customerDetails, monthly, interest, seizing, bookChecklist, hpRegister, branchWise, payBook, collectionDetails, overdue];
export const reportDef = (slug: string): ReportDef | undefined => REPORT_DEFS.find((d) => d.meta.slug === slug);

/** Reports that already have their own page; the hub links to them. `needs` is the permission the page itself requires. */
export const LINKED_REPORTS: { meta: Omit<ReportMeta, "columns">; needs: string; exportNeeds: string }[] = [
  { meta: { slug: "due-list", title: "Due List", group: "Collections", description: "Installments falling due in a chosen window, with the customer's contact details.", filters: [], path: "/collections/due" }, needs: "collections:view", exportNeeds: "collections:export" },
  { meta: { slug: "demand-and-collection", title: "Demand and Collection", group: "Collections", description: "What was due in a period against what was collected, account by account.", filters: [], path: "/collections/demand" }, needs: "collections:view", exportNeeds: "collections:export" },
  { meta: { slug: "customer-ledger", title: "Customer Ledger", group: "Accounts", description: "A customer's account-wise statement of installments charged and receipts credited.", filters: [], path: "/accounting/customer-ledger" }, needs: "accounting:view", exportNeeds: "accounting:export" },
  { meta: { slug: "account-closure-details", title: "Account Closure Details", group: "Finance", description: "Accounts closed in a period, with the amount collected and how long they ran.", filters: [], path: "/accounting/closures" }, needs: "accounting:view", exportNeeds: "accounting:export" },
  { meta: { slug: "day-book", title: "Day Book", group: "Accounts", description: "Every voucher and collection for a day, with debit and credit totals.", filters: [], path: "/accounting/day-book" }, needs: "accounting:view", exportNeeds: "accounting:export" },
  { meta: { slug: "outstanding-report", title: "Outstanding Report", group: "Collections", description: "What each open account still owes, with the oldest due date.", filters: [], path: "/accounting/outstanding" }, needs: "accounting:view", exportNeeds: "accounting:export" },
];
