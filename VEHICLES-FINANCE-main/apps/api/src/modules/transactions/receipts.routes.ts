import { Router, type Request } from "express";
import type pg from "pg";
import { z } from "zod";
import {
  RECEIPT_ACCOUNT_STATUSES,
  RECEIPT_STATUSES,
  allocateReceipt,
  amountInWords,
  formatPaise,
  isRealDate,
  paiseToDecimal,
  receiptSchema,
  reverseSchema,
  type AccountDues,
  type ReceiptDetail,
  type ReceiptListRow,
  type ReceiptParsed,
} from "@vfe/shared";
import { db, withTransaction } from "../../db/pool.js";
import { sendCsv } from "../../http/csv.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent, requirePermission, resolveBranch } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";
import { postCollectionVoucher, reverseCollectionVoucher } from "../accounting/collectionVoucher.js";

const EXPORT_LIMIT = 10_000;
const TODAY = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
const n = (v: string | number | null): number => Number(v ?? 0);

const idSchema = z.string().uuid();
const parseId = (raw: unknown): string => {
  const r = idSchema.safeParse(raw);
  if (!r.success) throw new HttpError(404, "Not found");
  return r.data;
};
const requireBranch = (req: Request): string => {
  if (!req.branchId) throw new HttpError(400, "Select a branch first");
  return req.branchId;
};

const FROM = `FROM receipts r
  JOIN finance_accounts f ON f.id = r.account_id
  JOIN customers c ON c.id = r.customer_id
  LEFT JOIN users cu ON cu.id = r.collected_by
  LEFT JOIN book_numbers b ON b.id = r.book_id`;
const COLS = `r.id, r.receipt_no, r.receipt_date::text AS receipt_date, r.account_id, f.account_no, r.customer_id, c.party_name AS customer_name,
  r.amount, r.payment_mode, r.instrument_no, cu.full_name AS collector, r.status,
  CASE WHEN b.id IS NULL THEN NULL ELSE b.code || ' / ' || r.book_receipt_no END AS book_label`;

interface ListRow {
  id: string; receipt_no: string; receipt_date: string; account_id: string; account_no: string; customer_id: string; customer_name: string;
  amount: string; payment_mode: string; instrument_no: string | null; collector: string | null; status: ReceiptListRow["status"]; book_label: string | null;
}
const toList = (r: ListRow): ReceiptListRow => ({
  id: r.id, receiptNo: r.receipt_no, receiptDate: r.receipt_date, accountId: r.account_id, accountNo: r.account_no, customerId: r.customer_id,
  customerName: r.customer_name, amount: n(r.amount), paymentMode: r.payment_mode, instrumentNo: r.instrument_no, collectedByName: r.collector,
  bookLabel: r.book_label, status: r.status,
});

const dateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").refine(isRealDate, "Not a real date").optional();
const listQuery = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(RECEIPT_STATUSES.map((s) => s.value) as [string, ...string[]]).optional(),
  mode: z.enum(["cash", "cheque", "ecs_nach", "upi", "bank_transfer"]).optional(),
  from: dateParam,
  to: dateParam,
  collectedBy: z.string().uuid().optional(),
  accountId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
  sort: z.string().max(40).optional(),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const SORTS: Record<string, string> = {
  receiptNo: "r.receipt_no", receiptDate: "r.receipt_date", customerName: "lower(c.party_name)", accountNo: "f.account_no", amount: "r.amount", status: "r.status", createdAt: "r.created_at",
};
const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

function buildList(req: Request) {
  const q = listQuery.parse(req.query);
  const params: unknown[] = [requireBranch(req)];
  const where = ["r.branch_id = $1"];
  const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace("?", `$${params.length}`)); };
  if (q.search) {
    params.push(`%${escapeLike(q.search)}%`);
    const t = `$${params.length}`;
    where.push(`(r.receipt_no ILIKE ${t} OR f.account_no ILIKE ${t} OR c.party_name ILIKE ${t} OR c.customer_no ILIKE ${t} OR r.instrument_no ILIKE ${t})`);
  }
  if (q.status) add("r.status = ?", q.status);
  if (q.mode) add("r.payment_mode = ?", q.mode);
  if (q.from) add("r.receipt_date >= ?", q.from);
  if (q.to) add("r.receipt_date <= ?", q.to);
  if (q.collectedBy) add("r.collected_by = ?", q.collectedBy);
  if (q.accountId) add("r.account_id = ?", q.accountId);
  if (q.customerId) add("r.customer_id = ?", q.customerId);
  const known = q.sort && SORTS[q.sort];
  const orderBy = `${known || "r.receipt_date"} ${known ? (q.dir === "desc" ? "DESC" : "ASC") : "DESC"} NULLS LAST, r.created_at DESC, r.id`;
  return { q, params, where: `WHERE ${where.join(" AND ")}`, orderBy };
}

async function loadDetail(client: pg.Pool | pg.PoolClient, id: string, branchId: string): Promise<ReceiptDetail | undefined> {
  const { rows } = await client.query<ListRow & {
    branch_name: string; branch_address: string | null; branch_phone: string | null; customer_no: string; village_town: string; district: string; state: string; pin_code: string;
    vehicle_label: string; registration_no: string | null; bank_name: string | null; narration: string | null; balance_after: string; created_by_name: string | null;
    created_at: Date; reversed_at: Date | null; reversed_by_name: string | null; reversal_reason: string | null;
  }>(
    `SELECT ${COLS}, br.name AS branch_name, br.address AS branch_address, br.phone AS branch_phone, c.customer_no, c.village_town, c.district, c.state, c.pin_code,
            v.manufacturer || ' ' || v.model AS vehicle_label, v.registration_no, r.bank_name, r.narration, r.balance_after, cb.full_name AS created_by_name,
            r.created_at, r.reversed_at, rb.full_name AS reversed_by_name, r.reversal_reason
       ${FROM}
       JOIN branches br ON br.id = r.branch_id
       JOIN vehicles v ON v.id = f.vehicle_id
       LEFT JOIN users cb ON cb.id = r.created_by
       LEFT JOIN users rb ON rb.id = r.reversed_by
      WHERE r.id = $1 AND r.branch_id = $2`, [id, branchId]);
  const r = rows[0];
  if (!r) return undefined;
  const al = await client.query<{ seq: number; due_date: string; amount: string; due_today: boolean }>(
    `SELECT i.seq, i.due_date::text AS due_date, a.amount, i.due_date > r.receipt_date AS later
       FROM receipt_allocations a JOIN finance_installments i ON i.id = a.installment_id JOIN receipts r ON r.id = a.receipt_id
      WHERE a.receipt_id = $1 ORDER BY i.seq`, [id]);
  const allocs = al.rows as unknown as { seq: number; due_date: string; amount: string; later: boolean }[];
  return {
    ...toList(r), branchName: r.branch_name, branchAddress: r.branch_address, branchPhone: r.branch_phone, customerNo: r.customer_no,
    customerAddress: `${r.village_town}, ${r.district}, ${r.state} - ${r.pin_code}`, vehicleLabel: r.vehicle_label, registrationNo: r.registration_no,
    bankName: r.bank_name, narration: r.narration, balanceAfter: n(r.balance_after), createdByName: r.created_by_name, createdAt: r.created_at.toISOString(),
    reversedAt: r.reversed_at?.toISOString() ?? null, reversedByName: r.reversed_by_name, reversalReason: r.reversal_reason,
    allocations: allocs.map((a) => ({ seq: a.seq, dueDate: a.due_date, amount: n(a.amount) })),
    // The part of the receipt applied to installments that were not yet due on the receipt date.
    advance: allocs.filter((a) => a.later).reduce((s, a) => s + n(a.amount), 0),
    inWords: amountInWords(n(r.amount)),
  };
}

async function dues(client: pg.Pool | pg.PoolClient, accountId: string, branchId: string): Promise<AccountDues | undefined> {
  const acc = (await client.query<{ account_no: string; customer_name: string; vehicle_label: string; status: string; total_payable: string; today: string }>(
    `SELECT f.account_no, c.party_name AS customer_name, v.manufacturer || ' ' || v.model AS vehicle_label, f.status, f.total_payable, ${TODAY}::text AS today
       FROM finance_accounts f JOIN customers c ON c.id = f.customer_id JOIN vehicles v ON v.id = f.vehicle_id WHERE f.id = $1 AND f.branch_id = $2`, [accountId, branchId])).rows[0];
  if (!acc) return undefined;
  const inst = (await client.query<{ seq: number; due_date: string; amount: string; paid_amount: string }>(
    "SELECT seq, due_date::text AS due_date, amount, paid_amount FROM finance_installments WHERE account_id = $1 ORDER BY seq", [accountId])).rows;
  const unpaid = inst.filter((i) => n(i.paid_amount) < n(i.amount)).map((i) => ({
    seq: i.seq, dueDate: i.due_date, amount: n(i.amount), remaining: n(i.amount) - n(i.paid_amount), overdue: i.due_date < acc.today,
  }));
  const received = inst.reduce((s, i) => s + n(i.paid_amount), 0);
  const overdue = unpaid.filter((u) => u.overdue);
  return {
    accountId, accountNo: acc.account_no, customerName: acc.customer_name, vehicleLabel: acc.vehicle_label, status: acc.status,
    totalPayable: n(acc.total_payable), received, outstanding: n(acc.total_payable) - received,
    overdueAmount: overdue.reduce((s, u) => s + u.remaining, 0), overdueCount: overdue.length,
    nextDue: unpaid[0] ? { seq: unpaid[0].seq, dueDate: unpaid[0].dueDate, remaining: unpaid[0].remaining } : null,
    installments: unpaid,
  };
}

export const receiptsRouter = Router();
receiptsRouter.use(authenticate, requirePasswordCurrent, resolveBranch);

receiptsRouter.get("/books", requirePermission("transactions:view"), asyncHandler(async (req, res) => {
  const { rows } = await db().query<{ id: string; code: string; receipt_from: number; receipt_to: number }>(
    "SELECT id, code, receipt_from, receipt_to FROM book_numbers WHERE branch_id = $1 AND status = 'active' ORDER BY code", [requireBranch(req)]);
  res.json({ books: rows.map((b) => ({ id: b.id, code: b.code, receiptFrom: b.receipt_from, receiptTo: b.receipt_to })) });
}));

receiptsRouter.get("/collectors", requirePermission("transactions:view"), asyncHandler(async (req, res) => {
  const { rows } = await db().query<{ id: string; full_name: string; role: string }>(
    `SELECT u.id, u.full_name, u.role FROM users u JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = $1
      WHERE u.is_active AND u.role IN ('collection_agent','finance_officer','branch_manager','accountant') ORDER BY u.full_name`, [requireBranch(req)]);
  res.json({ collectors: rows.map((r) => ({ id: r.id, fullName: r.full_name, role: r.role })) });
}));

receiptsRouter.get("/accounts/:id/dues", requirePermission("transactions:view"), asyncHandler(async (req, res) => {
  const d = await dues(db(), parseId(req.params.id), requireBranch(req));
  if (!d) throw new HttpError(404, "Not found");
  res.json({ dues: d });
}));

receiptsRouter.get("/receipts", requirePermission("transactions:view"), asyncHandler(async (req, res) => {
  const { q, params, where, orderBy } = buildList(req);
  const [rows, agg] = await Promise.all([
    db().query<ListRow>(`SELECT ${COLS} ${FROM} ${where} ORDER BY ${orderBy} LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`, params),
    db().query<{ n: string; posted: string; amount: string }>(`SELECT count(*) AS n, count(*) FILTER (WHERE r.status = 'posted') AS posted, COALESCE(sum(r.amount) FILTER (WHERE r.status = 'posted'), 0) AS amount ${FROM} ${where}`, params),
  ]);
  const a = agg.rows[0]!;
  res.json({ rows: rows.rows.map(toList), total: Number(a.n), page: q.page, pageSize: q.pageSize, postedCount: Number(a.posted), postedAmount: n(a.amount) });
}));

receiptsRouter.get("/receipts/export", requirePermission("transactions:export"), asyncHandler(async (req, res) => {
  const { params, where, orderBy } = buildList(req);
  const { rows } = await db().query<ListRow>(`SELECT ${COLS} ${FROM} ${where} ORDER BY ${orderBy} LIMIT ${EXPORT_LIMIT}`, params);
  await audit({ userId: req.user!.id, branchId: req.branchId ?? null, action: "export", entity: "receipts", after: { rows: rows.length }, ip: clientIp(req) });
  sendCsv(res, "receipts.csv", ["Receipt No", "Date", "Account No", "Customer", "Amount", "Mode", "Cheque / Reference", "Book / No", "Collected By", "Status"],
    rows.map((r) => [r.receipt_no, r.receipt_date, r.account_no, r.customer_name, paiseToDecimal(n(r.amount)), r.payment_mode, r.instrument_no, r.book_label, r.collector, r.status]));
}));

receiptsRouter.get("/receipts/:id", requirePermission("transactions:view"), asyncHandler(async (req, res) => {
  const d = await loadDetail(db(), parseId(req.params.id), requireBranch(req));
  if (!d) throw new HttpError(404, "Not found");
  res.json({ receipt: d });
}));

async function replay(client: pg.Pool | pg.PoolClient, key: string, branchId: string): Promise<{ id: string; receiptNo: string; accountId: string; amount: number } | undefined> {
  const r = (await client.query<{ id: string; receipt_no: string; account_id: string; amount: string }>("SELECT id, receipt_no, account_id, amount FROM receipts WHERE idempotency_key = $1 AND branch_id = $2", [key, branchId])).rows[0];
  return r ? { id: r.id, receiptNo: r.receipt_no, accountId: r.account_id, amount: n(r.amount) } : undefined;
}

receiptsRouter.post("/receipts", requirePermission("transactions:create"), asyncHandler(async (req, res) => {
  const input: ReceiptParsed = receiptSchema.parse(req.body);
  const branchId = requireBranch(req);

  const seen = await replay(db(), input.idempotencyKey, branchId);
  if (seen) {
    // The same request arriving twice (double click, retry) returns the receipt already posted; it never posts a second one.
    if (seen.accountId !== input.accountId || seen.amount !== input.amount) throw new HttpError(409, "This request key was already used for a different receipt. Reload the page and try again.");
    res.status(200).json({ id: seen.id, receiptNo: seen.receiptNo, replayed: true, fullyPaid: false });
    return;
  }

  try {
    const out = await withTransaction(async (client) => {
      const acc = (await client.query<{ account_no: string; status: string; finance_date: string; customer_id: string; total_payable: string; today: string }>(
        `SELECT account_no, status, finance_date::text AS finance_date, customer_id, total_payable, ${TODAY}::text AS today FROM finance_accounts WHERE id = $1 AND branch_id = $2 FOR UPDATE`,
        [input.accountId, branchId])).rows[0];
      if (!acc) throw new HttpError(400, "Finance account not found in this branch", { field: "accountId" });
      if (!(RECEIPT_ACCOUNT_STATUSES as readonly string[]).includes(acc.status)) throw new HttpError(400, `Receipts cannot be taken on a ${acc.status} account`, { field: "accountId" });
      if (input.receiptDate > acc.today) throw new HttpError(400, "Receipt date cannot be in the future", { field: "receiptDate" });
      if (input.receiptDate < acc.finance_date) throw new HttpError(400, "Receipt date cannot be before the finance date", { field: "receiptDate" });

      const collectorId = input.collectedBy ?? req.user!.id;
      const col = await client.query("SELECT 1 FROM users u JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = $2 WHERE u.id = $1 AND u.is_active", [collectorId, branchId]);
      if (!col.rows[0]) throw new HttpError(400, "Collector not found in this branch", { field: "collectedBy" });

      if (input.bookId) {
        const book = (await client.query<{ receipt_from: number; receipt_to: number }>("SELECT receipt_from, receipt_to FROM book_numbers WHERE id = $1 AND branch_id = $2 AND status = 'active'", [input.bookId, branchId])).rows[0];
        if (!book) throw new HttpError(400, "Receipt book not found in this branch", { field: "bookId" });
        if (input.bookReceiptNo! < book.receipt_from || input.bookReceiptNo! > book.receipt_to)
          throw new HttpError(400, `Receipt number must be between ${book.receipt_from} and ${book.receipt_to} for this book`, { field: "bookReceiptNo" });
      }

      if (!input.confirmDuplicate) {
        const dup = (await client.query<{ receipt_no: string }>(
          `SELECT receipt_no FROM receipts WHERE account_id = $1 AND amount = $2 AND payment_mode = $3 AND status = 'posted' AND created_at > now() - interval '10 minutes' LIMIT 1`,
          [input.accountId, input.amount, input.paymentMode])).rows[0];
        if (dup) throw new HttpError(409, `A receipt for the same amount was recorded a moment ago (${dup.receipt_no}). If this is a separate payment, confirm to continue.`, { duplicateOf: dup.receipt_no });
      }

      const inst = (await client.query<{ id: string; seq: number; amount: string; paid_amount: string }>(
        "SELECT id, seq, amount, paid_amount FROM finance_installments WHERE account_id = $1 ORDER BY seq FOR UPDATE", [input.accountId])).rows;
      const paidBefore = inst.reduce((s, i) => s + n(i.paid_amount), 0);
      const { allocations, unallocated } = allocateReceipt(inst.map((i) => ({ id: i.id, seq: i.seq, amount: n(i.amount), paidAmount: n(i.paid_amount) })), input.amount);
      if (unallocated > 0)
        throw new HttpError(400, `Amount is more than the ${formatPaise(n(acc.total_payable) - paidBefore)} still outstanding on this account`, { field: "amount" });
      const balanceAfter = n(acc.total_payable) - paidBefore - input.amount;

      const seq = await client.query<{ n: string }>("SELECT nextval('receipt_no_seq') AS n");
      const receiptNo = `R${seq.rows[0]!.n.padStart(6, "0")}`;
      const ins = await client.query<{ id: string }>(
        `INSERT INTO receipts (receipt_no, branch_id, account_id, customer_id, receipt_date, amount, payment_mode, bank_name, instrument_no, narration, book_id, book_receipt_no,
                               collected_by, balance_after, idempotency_key, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
        [receiptNo, branchId, input.accountId, acc.customer_id, input.receiptDate, input.amount, input.paymentMode, input.bankName ?? null, input.instrumentNo ?? null, input.narration ?? null,
          input.bookId ?? null, input.bookReceiptNo ?? null, collectorId, balanceAfter, input.idempotencyKey, req.user!.id]);
      const id = ins.rows[0]!.id;
      await client.query(
        "INSERT INTO receipt_allocations (receipt_id, installment_id, amount) SELECT $1, * FROM unnest($2::uuid[], $3::bigint[])",
        [id, allocations.map((a) => a.installmentId), allocations.map((a) => a.amount)]);
      await postCollectionVoucher(client, { allocations: allocations.map((a) => ({ installmentId: a.installmentId, amount: a.amount })), receiptId: id, receiptNo, branchId, financeAccountId: input.accountId, date: input.receiptDate, amount: input.amount, mode: input.paymentMode, accountNo: acc.account_no, userId: req.user!.id });
      await audit({ userId: req.user!.id, branchId, action: "create", entity: "receipt", entityId: id,
        after: { receiptNo, accountId: input.accountId, amount: input.amount, mode: input.paymentMode, date: input.receiptDate, installments: allocations.map((a) => a.seq), balanceAfter }, ip: clientIp(req) }, client);
      return { id, receiptNo, fullyPaid: balanceAfter === 0 };
    });
    res.status(201).json(out);
  } catch (e) {
    const err = e as { code?: string; constraint?: string };
    if (err?.code === "23505") {
      if (err.constraint === "receipts_instrument_idx") throw new HttpError(409, "This cheque or reference number has already been recorded for this account", { field: "instrumentNo" });
      if (err.constraint === "receipts_book_no_idx") throw new HttpError(409, "This receipt number has already been used in that book", { field: "bookReceiptNo" });
      if (err.constraint === "receipts_idempotency_key_key") {
        const again = await replay(db(), input.idempotencyKey, branchId);
        if (again) { res.status(200).json({ id: again.id, receiptNo: again.receiptNo, replayed: true, fullyPaid: false }); return; }
      }
    }
    throw e;
  }
}));

receiptsRouter.post("/receipts/:id/reverse", requirePermission("transactions:edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const { reason } = reverseSchema.parse(req.body);
  const branchId = requireBranch(req);
  await withTransaction(async (client) => {
    const row = (await client.query<{ status: string; account_id: string; receipt_no: string; amount: string }>(
      "SELECT status, account_id, receipt_no, amount FROM receipts WHERE id = $1 AND branch_id = $2 FOR UPDATE", [id, branchId])).rows[0];
    if (!row) throw new HttpError(404, "Not found");
    if (row.status !== "posted") throw new HttpError(409, "This receipt has already been reversed");
    const acc = (await client.query<{ status: string }>("SELECT status FROM finance_accounts WHERE id = $1 FOR UPDATE", [row.account_id])).rows[0]!;
    if (acc.status === "closed") throw new HttpError(409, "The account is closed, so this receipt can no longer be reversed");
    await client.query("SELECT 1 FROM finance_installments WHERE account_id = $1 FOR UPDATE", [row.account_id]);
    await client.query("UPDATE receipts SET status = 'reversed', reversed_at = now(), reversed_by = $1, reversal_reason = $2 WHERE id = $3", [req.user!.id, reason, id]);
    await reverseCollectionVoucher(client, id, req.user!.id, reason);
    await audit({ userId: req.user!.id, branchId, action: "reverse", entity: "receipt", entityId: id, before: { status: "posted" }, after: { status: "reversed", reason, receiptNo: row.receipt_no, amount: n(row.amount) }, ip: clientIp(req) }, client);
  });
  res.status(204).end();
}));
