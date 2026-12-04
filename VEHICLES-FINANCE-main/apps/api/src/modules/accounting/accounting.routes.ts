import { Router, type Request } from "express";
import type pg from "pg";
import { z } from "zod";
import {
  LEDGER_NATURES,
  VOUCHER_TYPES,
  buildVoucherLines,
  hasPermission,
  isRealDate,
  ledgerAccountSchema,
  normalSide,
  paiseToDecimal,
  reverseSchema,
  voucherSchema,
  type ClosureRow,
  type CustomerLedger,
  type CustomerLedgerRow,
  type DayBook,
  type LedgerAccountRow,
  type LedgerEntry,
  type LedgerNature,
  type LedgerReport,
  type OutstandingRow,
  type TrialBalance,
  type TrialBalanceRow,
  type VoucherDetail,
  type VoucherListRow,
  type VoucherType,
} from "@vfe/shared";
import { db, withTransaction } from "../../db/pool.js";
import { sendCsv } from "../../http/csv.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent, requirePermission, resolveBranch } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";
import { assertPeriodOpen } from "./periodLock.js";

const TODAY = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
const EXPORT_LIMIT = 10_000;
const n = (v: string | number | null | undefined): number => Number(v ?? 0);
const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);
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
const dateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").refine(isRealDate, "Not a real date");
const pageParams = { page: z.coerce.number().int().min(1).max(100000).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25), dir: z.enum(["asc", "desc"]).default("asc") };
const todayIST = async (): Promise<string> => (await db().query<{ d: string }>(`SELECT ${TODAY}::text AS d`)).rows[0]!.d;

export const accountingRouter = Router();
accountingRouter.use(authenticate, requirePasswordCurrent, resolveBranch);

/* ------------------------------ account master ------------------------------ */

const ACCOUNT_SORTS: Record<string, string> = { code: "a.code", name: "lower(a.name)", nature: "a.nature", kind: "a.kind", status: "a.status", entries: "entries" };
const accountQuery = z.object({
  search: z.string().trim().max(100).optional(), nature: z.enum(LEDGER_NATURES.map((x) => x.value) as [string, ...string[]]).optional(),
  kind: z.enum(["general", "cash", "bank"]).optional(), status: z.enum(["active", "inactive"]).optional(), sort: z.string().default("code"), ...pageParams,
});
interface AccountDb { id: string; code: string; name: string; nature: LedgerNature; kind: "general" | "cash" | "bank"; system_key: string | null; status: "active" | "inactive"; entries: string }
const toAccount = (r: AccountDb): LedgerAccountRow => ({ id: r.id, code: r.code, name: r.name, nature: r.nature, kind: r.kind, isSystem: r.system_key !== null, status: r.status, entries: n(r.entries) });

accountingRouter.get("/accounts", requirePermission("accounting:view"), asyncHandler(async (req, res) => {
  const q = accountQuery.parse(req.query);
  const where: string[] = []; const params: unknown[] = [];
  if (q.search) { params.push(`%${escapeLike(q.search)}%`); where.push(`(a.code ILIKE $${params.length} OR a.name ILIKE $${params.length})`); }
  for (const [col, v] of [["nature", q.nature], ["kind", q.kind], ["status", q.status]] as const) if (v) { params.push(v); where.push(`a.${col} = $${params.length}`); }
  const W = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = n((await db().query<{ c: string }>(`SELECT count(*) AS c FROM ledger_accounts a ${W}`, params)).rows[0]!.c);
  // Entry counts are for the selected branch; with no branch selected they are simply zero.
  params.push(req.branchId ?? "00000000-0000-0000-0000-000000000000", q.pageSize, (q.page - 1) * q.pageSize);
  const bi = params.length - 2;
  const rows = (await db().query<AccountDb>(
    `SELECT a.id, a.code, a.name, a.nature, a.kind, a.system_key, a.status,
            (SELECT count(*) FROM voucher_lines l JOIN vouchers v ON v.id = l.voucher_id WHERE l.account_id = a.id AND v.branch_id = $${bi} AND v.status = 'posted') AS entries
       FROM ledger_accounts a ${W} ORDER BY ${ACCOUNT_SORTS[q.sort] ?? "a.code"} ${q.dir === "desc" ? "DESC" : "ASC"}, a.code LIMIT $${bi + 1} OFFSET $${bi + 2}`, params)).rows;
  res.json({ rows: rows.map(toAccount), total, page: q.page, pageSize: q.pageSize });
}));

/** Active accounts for the pickers on the voucher forms. */
accountingRouter.get("/accounts/options", requirePermission("accounting:view"), asyncHandler(async (_req, res) => {
  const { rows } = await db().query<{ id: string; code: string; name: string; nature: string; kind: string; system_key: string | null }>(
    "SELECT id, code, name, nature, kind, system_key FROM ledger_accounts WHERE status = 'active' ORDER BY code");
  res.json({ accounts: rows.map((r) => ({ id: r.id, code: r.code, name: r.name, nature: r.nature, kind: r.kind, isSystem: r.system_key !== null })) });
}));

const mapAccountConflict = (e: unknown): never => {
  const err = e as { code?: string; constraint?: string };
  if (err?.code === "23505") {
    if (err.constraint === "ledger_accounts_code_key") throw new HttpError(409, "An account with this code already exists", { field: "code" });
    if (err.constraint === "ledger_accounts_name_idx") throw new HttpError(409, "An account with this name already exists", { field: "name" });
  }
  if (err?.code === "23514") throw new HttpError(409, (e as Error).message);
  throw e;
};

accountingRouter.post("/accounts", requirePermission("accounting:create"), asyncHandler(async (req, res) => {
  const input = ledgerAccountSchema.parse(req.body);
  try {
    const row = (await db().query<{ id: string }>(
      "INSERT INTO ledger_accounts (code, name, nature, kind, status, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [input.code, input.name, input.nature, input.kind, input.status, req.user!.id])).rows[0]!;
    await audit({ userId: req.user!.id, action: "create", entity: "ledger_account", entityId: row.id, after: input, ip: clientIp(req) });
    res.status(201).json({ id: row.id });
  } catch (e) { mapAccountConflict(e); }
}));

accountingRouter.put("/accounts/:id", requirePermission("accounting:edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const input = ledgerAccountSchema.parse(req.body);
  try {
    await withTransaction(async (client) => {
      const before = (await client.query("SELECT code, name, nature, kind, status, system_key FROM ledger_accounts WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!before) throw new HttpError(404, "Not found");
      if (before.system_key && input.code !== before.code) throw new HttpError(409, "The code of a system account cannot be changed", { field: "code" });
      await client.query("UPDATE ledger_accounts SET code=$2, name=$3, nature=$4, kind=$5, status=$6, updated_at=now() WHERE id=$1", [id, input.code, input.name, input.nature, input.kind, input.status]);
      await audit({ userId: req.user!.id, action: "update", entity: "ledger_account", entityId: id, before, after: input, ip: clientIp(req) }, client);
    });
    res.status(204).end();
  } catch (e) { mapAccountConflict(e); }
}));

accountingRouter.delete("/accounts/:id", requirePermission("accounting:delete"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  try {
    await withTransaction(async (client) => {
      const before = (await client.query("SELECT code, name, system_key FROM ledger_accounts WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!before) throw new HttpError(404, "Not found");
      if (before.system_key) throw new HttpError(409, "System accounts cannot be deleted");
      if ((await client.query("SELECT 1 FROM voucher_lines WHERE account_id = $1 LIMIT 1", [id])).rows[0]) throw new HttpError(409, "This account has entries, so it cannot be deleted. Mark it inactive instead.");
      await client.query("DELETE FROM ledger_accounts WHERE id = $1", [id]);
      await audit({ userId: req.user!.id, action: "delete", entity: "ledger_account", entityId: id, before, ip: clientIp(req) }, client);
    });
    res.status(204).end();
  } catch (e) { mapAccountConflict(e); }
}));

/* --------------------------------- vouchers --------------------------------- */

const VOUCHER_SORTS: Record<string, string> = { voucherNo: "v.voucher_no", voucherDate: "v.voucher_date", total: "v.total", status: "v.status", createdAt: "v.created_at" };
const voucherQuery = z.object({
  search: z.string().trim().max(100).optional(), type: z.enum(VOUCHER_TYPES.map((t) => t.value) as [string, ...string[]]).optional(), status: z.enum(["posted", "reversed"]).optional(),
  from: dateParam.optional(), to: dateParam.optional(), sort: z.string().default("voucherDate"), ...pageParams, dir: z.enum(["asc", "desc"]).default("desc"),
});
interface VoucherDb { id: string; voucher_no: string; voucher_type: VoucherType; voucher_date: string; narration: string | null; total: string; status: "posted" | "reversed"; created_by_name: string | null }
const V_COLS = `v.id, v.voucher_no, v.voucher_type, v.voucher_date::text AS voucher_date, v.narration, v.total, v.status, u.full_name AS created_by_name`;
const toVoucher = (r: VoucherDb): VoucherListRow => ({ id: r.id, voucherNo: r.voucher_no, voucherType: r.voucher_type, voucherDate: r.voucher_date, narration: r.narration, total: n(r.total), status: r.status, createdByName: r.created_by_name });

function voucherWhere(q: z.infer<typeof voucherQuery>, branchId: string): { where: string; params: unknown[] } {
  const where = ["v.branch_id = $1"]; const params: unknown[] = [branchId];
  if (q.type) { params.push(q.type); where.push(`v.voucher_type = $${params.length}`); }
  if (q.status) { params.push(q.status); where.push(`v.status = $${params.length}`); }
  if (q.from) { params.push(q.from); where.push(`v.voucher_date >= $${params.length}`); }
  if (q.to) { params.push(q.to); where.push(`v.voucher_date <= $${params.length}`); }
  if (q.search) { params.push(`%${escapeLike(q.search)}%`); where.push(`(v.voucher_no ILIKE $${params.length} OR v.narration ILIKE $${params.length})`); }
  return { where: where.join(" AND "), params };
}

accountingRouter.get("/vouchers", requirePermission("accounting:view"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const q = voucherQuery.parse(req.query);
  const { where, params } = voucherWhere(q, b);
  const agg = (await db().query<{ c: string; t: string }>(`SELECT count(*) AS c, COALESCE(sum(v.total) FILTER (WHERE v.status='posted'),0) AS t FROM vouchers v WHERE ${where}`, params)).rows[0]!;
  const p2 = [...params, q.pageSize, (q.page - 1) * q.pageSize];
  const rows = (await db().query<VoucherDb>(
    `SELECT ${V_COLS} FROM vouchers v LEFT JOIN users u ON u.id = v.created_by WHERE ${where}
     ORDER BY ${VOUCHER_SORTS[q.sort] ?? "v.voucher_date"} ${q.dir === "asc" ? "ASC" : "DESC"}, v.voucher_no DESC LIMIT $${p2.length - 1} OFFSET $${p2.length}`, p2)).rows;
  res.json({ rows: rows.map(toVoucher), total: n(agg.c), postedTotal: n(agg.t), page: q.page, pageSize: q.pageSize });
}));

accountingRouter.get("/vouchers/export", requirePermission("accounting:export"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const q = voucherQuery.parse(req.query);
  const { where, params } = voucherWhere(q, b);
  const rows = (await db().query<VoucherDb>(`SELECT ${V_COLS} FROM vouchers v LEFT JOIN users u ON u.id = v.created_by WHERE ${where} ORDER BY v.voucher_date, v.voucher_no LIMIT ${EXPORT_LIMIT}`, params)).rows;
  await audit({ userId: req.user!.id, branchId: b, action: "export", entity: "vouchers", after: { rows: rows.length }, ip: clientIp(req) });
  sendCsv(res, "vouchers.csv", ["Voucher No", "Type", "Date", "Narration", "Amount", "Status", "Entered by"],
    rows.map((r) => [r.voucher_no, r.voucher_type, r.voucher_date, r.narration, paiseToDecimal(n(r.total)), r.status, r.created_by_name]));
}));

async function loadVoucher(client: pg.Pool | pg.PoolClient, id: string, branchId: string): Promise<VoucherDetail | undefined> {
  const v = (await client.query<VoucherDb & { branch_name: string; receipt_id: string | null; created_at: string; reversal_reason: string | null; reversed_at: string | null; reversed_by_name: string | null }>(
    `SELECT ${V_COLS}, br.name AS branch_name, v.receipt_id, v.created_at::text AS created_at, v.reversal_reason, v.reversed_at::text AS reversed_at, ru.full_name AS reversed_by_name
       FROM vouchers v JOIN branches br ON br.id = v.branch_id LEFT JOIN users u ON u.id = v.created_by LEFT JOIN users ru ON ru.id = v.reversed_by
      WHERE v.id = $1 AND v.branch_id = $2`, [id, branchId])).rows[0];
  if (!v) return undefined;
  const lines = (await client.query<{ seq: number; account_id: string; code: string; name: string; debit: string; credit: string; fa: string | null }>(
    `SELECT l.seq, l.account_id, a.code, a.name, l.debit, l.credit, f.account_no AS fa FROM voucher_lines l JOIN ledger_accounts a ON a.id = l.account_id
       LEFT JOIN finance_accounts f ON f.id = l.finance_account_id WHERE l.voucher_id = $1 ORDER BY l.seq`, [id])).rows;
  return { ...toVoucher(v), branchName: v.branch_name, receiptId: v.receipt_id, createdAt: v.created_at, reversalReason: v.reversal_reason, reversedAt: v.reversed_at, reversedByName: v.reversed_by_name,
    lines: lines.map((l) => ({ seq: l.seq, accountId: l.account_id, accountCode: l.code, accountName: l.name, debit: n(l.debit), credit: n(l.credit), financeAccountNo: l.fa })) };
}

accountingRouter.get("/vouchers/:id", requirePermission("accounting:view"), asyncHandler(async (req, res) => {
  const v = await loadVoucher(db(), parseId(req.params.id), requireBranch(req));
  if (!v) throw new HttpError(404, "Not found");
  res.json({ voucher: v });
}));

const PREFIX: Record<string, { seq: string; prefix: string }> = {
  payment: { seq: "payment_voucher_seq", prefix: "PV" }, receipt: { seq: "receipt_voucher_seq", prefix: "RV" },
  journal: { seq: "journal_voucher_seq", prefix: "JV" }, contra: { seq: "contra_voucher_seq", prefix: "CV" },
};

accountingRouter.post("/vouchers", requirePermission("accounting:create"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const input = voucherSchema.parse(req.body);
  const built = buildVoucherLines(input);
  try {
    const out = await withTransaction(async (client) => {
      const seen = (await client.query<{ id: string; voucher_no: string; voucher_type: string; total: string }>("SELECT id, voucher_no, voucher_type, total FROM vouchers WHERE idempotency_key = $1", [input.idempotencyKey])).rows[0];
      if (seen) {
        if (seen.voucher_type !== input.type || n(seen.total) !== built.total) throw new HttpError(409, "This request key was already used for a different voucher");
        return { id: seen.id, voucherNo: seen.voucher_no, replayed: true };
      }
      const today = (await client.query<{ d: string }>(`SELECT ${TODAY}::text AS d`)).rows[0]!.d;
      if (input.voucherDate > today) throw new HttpError(400, "Date cannot be in the future", { field: "voucherDate" });
      await assertPeriodOpen(client, b, input.voucherDate);

      const ids = [...new Set(built.lines.map((l) => l.accountId))];
      const accts = (await client.query<{ id: string; kind: string; status: string; system_key: string | null; name: string }>("SELECT id, kind, status, system_key, name FROM ledger_accounts WHERE id = ANY($1::uuid[])", [ids])).rows;
      const byId = new Map(accts.map((a) => [a.id, a]));
      const fieldFor = (accountId: string): string => {
        if (input.type === "contra") return accountId === input.accountId ? "accountId" : "toAccountId";
        if (input.type !== "journal" && accountId === input.accountId) return "accountId";
        return `lines.${input.lines.findIndex((l) => l.accountId === accountId)}.accountId`;
      };
      for (const id of ids) {
        const a = byId.get(id);
        if (!a) throw new HttpError(400, "Account not found", { field: fieldFor(id) });
        if (a.status !== "active") throw new HttpError(400, `${a.name} is inactive`, { field: fieldFor(id) });
        if (a.system_key === "hp_receivable") throw new HttpError(400, "Hire Purchase Receivable is posted by customer receipts and cannot be used in a voucher", { field: fieldFor(id) });
        const header = (input.type !== "journal" && id === input.accountId) || (input.type === "contra" && id === input.toAccountId);
        const cashBank = a.kind === "cash" || a.kind === "bank";
        if (header && !cashBank) throw new HttpError(400, "Choose a cash or bank account", { field: fieldFor(id) });
        if (!header && (input.type === "payment" || input.type === "receipt") && cashBank) throw new HttpError(400, "To move money between cash and bank accounts, use a Contra entry", { field: fieldFor(id) });
      }

      const seq = PREFIX[input.type]!;
      const no = `${seq.prefix}${(await client.query<{ n: string }>(`SELECT nextval('${seq.seq}') AS n`)).rows[0]!.n.padStart(6, "0")}`;
      const v = (await client.query<{ id: string }>(
        `INSERT INTO vouchers (voucher_no, voucher_type, branch_id, voucher_date, narration, total, idempotency_key, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [no, input.type, b, input.voucherDate, input.narration ?? null, built.total, input.idempotencyKey, req.user!.id])).rows[0]!;
      await client.query(
        "INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit) SELECT $1, s, a, d, c FROM unnest($2::int[], $3::uuid[], $4::bigint[], $5::bigint[]) AS t(s, a, d, c)",
        [v.id, built.lines.map((_, i) => i + 1), built.lines.map((l) => l.accountId), built.lines.map((l) => l.debit), built.lines.map((l) => l.credit)]);
      await audit({ userId: req.user!.id, branchId: b, action: "create", entity: "voucher", entityId: v.id, after: { voucherNo: no, type: input.type, date: input.voucherDate, total: built.total, lines: built.lines.length }, ip: clientIp(req) }, client);
      return { id: v.id, voucherNo: no, replayed: false };
    });
    res.status(out.replayed ? 200 : 201).json(out);
  } catch (e) {
    const err = e as { code?: string; constraint?: string };
    if (err?.code === "23505" && err.constraint === "vouchers_idempotency_key_key") {
      const again = (await db().query<{ id: string; voucher_no: string }>("SELECT id, voucher_no FROM vouchers WHERE idempotency_key = $1", [input.idempotencyKey])).rows[0];
      if (again) { res.status(200).json({ id: again.id, voucherNo: again.voucher_no, replayed: true }); return; }
    }
    throw e;
  }
}));

accountingRouter.post("/vouchers/:id/reverse", requirePermission("accounting:edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const { reason } = reverseSchema.parse(req.body);
  const b = requireBranch(req);
  await withTransaction(async (client) => {
    const v = (await client.query<{ status: string; voucher_type: string; voucher_no: string; total: string; voucher_date: string }>("SELECT status, voucher_type, voucher_no, total, voucher_date::text AS voucher_date FROM vouchers WHERE id = $1 AND branch_id = $2 FOR UPDATE", [id, b])).rows[0];
    if (!v) throw new HttpError(404, "Not found");
    if (v.voucher_type === "collection") throw new HttpError(409, "This entry comes from a customer receipt. Reverse the receipt instead.");
    if (v.voucher_type === "opening") throw new HttpError(409, "Opening balances are reversed from the Opening Balances screen.");
    if (v.voucher_type === "disbursement") throw new HttpError(409, "A loan disbursement is not reversed on its own. Close or correct the finance account instead.");
    if (v.voucher_type === "closing") throw new HttpError(409, "A year-end closing is undone by reopening the year, from the Year-end Closing screen.");
    if (v.status !== "posted") throw new HttpError(409, "This voucher has already been reversed");
    await assertPeriodOpen(client, b, v.voucher_date);
    await client.query("UPDATE vouchers SET status='reversed', reversal_reason=$2, reversed_at=now(), reversed_by=$3 WHERE id=$1", [id, reason, req.user!.id]);
    await audit({ userId: req.user!.id, branchId: b, action: "reverse", entity: "voucher", entityId: id, before: { status: "posted" }, after: { status: "reversed", reason, voucherNo: v.voucher_no, total: n(v.total) }, ip: clientIp(req) }, client);
  });
  res.status(204).end();
}));

/* ---------------------------------- ledgers ---------------------------------- */

const periodQuery = z.object({ from: dateParam.optional(), to: dateParam.optional() });
/** Default period: the current Indian financial year (1 April) up to today. */
async function period(q: { from?: string | undefined; to?: string | undefined }): Promise<{ from: string; to: string }> {
  const to = q.to ?? (await todayIST());
  const year = Number(to.slice(0, 4));
  const from = q.from ?? `${Number(to.slice(5, 7)) >= 4 ? year : year - 1}-04-01`;
  if (from > to) throw new HttpError(400, "The end date cannot be before the start date");
  return { from, to };
}
const wantCsv = (req: Request): boolean => req.query.format === "csv";

async function buildLedger(branchId: string, accountId: string, from: string, to: string): Promise<LedgerReport> {
  const a = (await db().query<{ id: string; code: string; name: string; nature: LedgerNature; kind: "general" | "cash" | "bank" }>("SELECT id, code, name, nature, kind FROM ledger_accounts WHERE id = $1", [accountId])).rows[0];
  if (!a) throw new HttpError(404, "Account not found");
  const side = normalSide(a.nature);
  const sign = side === "dr" ? 1 : -1;
  const open = (await db().query<{ net: string }>(
    `SELECT COALESCE(sum(l.debit - l.credit),0) AS net FROM voucher_lines l JOIN vouchers v ON v.id = l.voucher_id
      WHERE l.account_id = $1 AND v.branch_id = $2 AND v.status = 'posted' AND v.voucher_date < $3`, [accountId, branchId, from])).rows[0]!;
  const rows = (await db().query<{ date: string; id: string; no: string; type: VoucherType; narration: string | null; debit: string; credit: string; against: string | null; others: string }>(
    `SELECT v.voucher_date::text AS date, v.id, v.voucher_no AS no, v.voucher_type AS type, v.narration, l.debit, l.credit,
            (SELECT string_agg(DISTINCT a2.name, ', ') FROM voucher_lines l2 JOIN ledger_accounts a2 ON a2.id = l2.account_id WHERE l2.voucher_id = v.id AND l2.account_id <> l.account_id) AS against,
            (SELECT count(DISTINCT l2.account_id) FROM voucher_lines l2 WHERE l2.voucher_id = v.id AND l2.account_id <> l.account_id) AS others
       FROM voucher_lines l JOIN vouchers v ON v.id = l.voucher_id
      WHERE l.account_id = $1 AND v.branch_id = $2 AND v.status = 'posted' AND v.voucher_date BETWEEN $3 AND $4
      ORDER BY v.voucher_date, v.created_at, v.voucher_no, l.seq`, [accountId, branchId, from, to])).rows;
  let bal = sign * n(open.net); const opening = bal; let td = 0, tc = 0;
  const entries: LedgerEntry[] = rows.map((r) => {
    const d = n(r.debit), c = n(r.credit);
    bal += sign * (d - c); td += d; tc += c;
    return { date: r.date, voucherId: r.id, voucherNo: r.no, voucherType: r.type, narration: r.narration, against: n(r.others) > 1 ? "Various" : (r.against ?? "—"), debit: d, credit: c, balance: bal };
  });
  return { account: { id: a.id, code: a.code, name: a.name, nature: a.nature, kind: a.kind }, from, to, openingBalance: opening, entries, totalDebit: td, totalCredit: tc, closingBalance: bal, side };
}

accountingRouter.get("/ledger", requirePermission("accounting:view"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const q = periodQuery.extend({ accountId: z.string().uuid("Choose an account") }).parse(req.query);
  const { from, to } = await period(q);
  const rep = await buildLedger(b, q.accountId, from, to);
  if (wantCsv(req)) {
    await exportGuard(req, `ledger ${rep.account.code}`, rep.entries.length, b);
    sendCsv(res, `ledger-${rep.account.code}.csv`, ["Date", "Voucher", "Type", "Against", "Narration", "Debit", "Credit", `Balance (${rep.side.toUpperCase()})`],
      [["", "", "", "", "Opening balance", "", "", paiseToDecimal(rep.openingBalance)], ...rep.entries.map((e) => [e.date, e.voucherNo, e.voucherType, e.against, e.narration, paiseToDecimal(e.debit), paiseToDecimal(e.credit), paiseToDecimal(e.balance)]),
        ["", "", "", "", "Closing balance", paiseToDecimal(rep.totalDebit), paiseToDecimal(rep.totalCredit), paiseToDecimal(rep.closingBalance)]]);
    return;
  }
  res.json(rep);
}));

async function exportGuard(req: Request, what: string, rows: number, branchId: string): Promise<void> {
  if (!hasPermission(req.user!.role, "accounting:export")) throw new HttpError(403, "You do not have permission to do this");
  await audit({ userId: req.user!.id, branchId, action: "export", entity: "accounting_report", after: { report: what, rows }, ip: clientIp(req) });
}

/** Cash Book and Bank Book are ledgers of the cash and bank accounts; the picker only offers those. */
accountingRouter.get("/books", requirePermission("accounting:view"), asyncHandler(async (req, res) => {
  const q = z.object({ kind: z.enum(["cash", "bank"]) }).parse(req.query);
  const { rows } = await db().query<{ id: string; code: string; name: string }>("SELECT id, code, name FROM ledger_accounts WHERE kind = $1 ORDER BY (system_key IS NULL), code", [q.kind]);
  res.json({ accounts: rows });
}));

accountingRouter.get("/trial-balance", requirePermission("accounting:view"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const { from, to } = await period(periodQuery.parse(req.query));
  const { rows } = await db().query<{ id: string; code: string; name: string; nature: LedgerNature; open_net: string; dr: string; cr: string }>(
    `SELECT a.id, a.code, a.name, a.nature,
            COALESCE(sum(l.debit - l.credit) FILTER (WHERE v.voucher_date < $2),0) AS open_net,
            COALESCE(sum(l.debit) FILTER (WHERE v.voucher_date BETWEEN $2 AND $3),0) AS dr,
            COALESCE(sum(l.credit) FILTER (WHERE v.voucher_date BETWEEN $2 AND $3),0) AS cr
       FROM ledger_accounts a
       LEFT JOIN (voucher_lines l JOIN vouchers v ON v.id = l.voucher_id AND v.branch_id = $1 AND v.status = 'posted' AND v.voucher_date <= $3) ON l.account_id = a.id
      GROUP BY a.id, a.code, a.name, a.nature ORDER BY a.code`, [b, from, to]);
  const out: TrialBalanceRow[] = [];
  for (const r of rows) {
    const o = n(r.open_net), d = n(r.dr), c = n(r.cr), close = o + d - c;
    if (o === 0 && d === 0 && c === 0) continue;
    out.push({ accountId: r.id, code: r.code, name: r.name, nature: r.nature, openingDr: o > 0 ? o : 0, openingCr: o < 0 ? -o : 0, debit: d, credit: c, closingDr: close > 0 ? close : 0, closingCr: close < 0 ? -close : 0 });
  }
  const sum = (k: keyof TrialBalanceRow): number => out.reduce((s, r) => s + (r[k] as number), 0);
  const totals = { openingDr: sum("openingDr"), openingCr: sum("openingCr"), debit: sum("debit"), credit: sum("credit"), closingDr: sum("closingDr"), closingCr: sum("closingCr") };
  const tb: TrialBalance = { from, to, rows: out, totals, balanced: totals.openingDr === totals.openingCr && totals.debit === totals.credit && totals.closingDr === totals.closingCr };
  if (wantCsv(req)) {
    await exportGuard(req, "trial balance", out.length, b);
    sendCsv(res, "trial-balance.csv", ["Code", "Account", "Opening Dr", "Opening Cr", "Debit", "Credit", "Closing Dr", "Closing Cr"],
      [...out.map((r) => [r.code, r.name, ...[r.openingDr, r.openingCr, r.debit, r.credit, r.closingDr, r.closingCr].map(paiseToDecimal)]), ["", "Total", ...[totals.openingDr, totals.openingCr, totals.debit, totals.credit, totals.closingDr, totals.closingCr].map(paiseToDecimal)]]);
    return;
  }
  res.json(tb);
}));

accountingRouter.get("/day-book", requirePermission("accounting:view"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const q = z.object({ date: dateParam.optional() }).parse(req.query);
  const date = q.date ?? (await todayIST());
  const vs = (await db().query<VoucherDb>(`SELECT ${V_COLS} FROM vouchers v LEFT JOIN users u ON u.id = v.created_by WHERE v.branch_id = $1 AND v.voucher_date = $2 ORDER BY v.created_at, v.voucher_no`, [b, date])).rows;
  const ls = (await db().query<{ voucher_id: string; code: string; name: string; debit: string; credit: string }>(
    `SELECT l.voucher_id, a.code, a.name, l.debit, l.credit FROM voucher_lines l JOIN ledger_accounts a ON a.id = l.account_id JOIN vouchers v ON v.id = l.voucher_id
      WHERE v.branch_id = $1 AND v.voucher_date = $2 ORDER BY l.voucher_id, l.seq`, [b, date])).rows;
  const vouchers = vs.map((v) => ({ ...toVoucher(v), lines: ls.filter((l) => l.voucher_id === v.id).map((l) => ({ accountCode: l.code, accountName: l.name, debit: n(l.debit), credit: n(l.credit) })) }));
  const posted = vouchers.filter((v) => v.status === "posted");
  const out: DayBook = { date, vouchers, totalDebit: posted.reduce((s, v) => s + v.lines.reduce((x, l) => x + l.debit, 0), 0), totalCredit: posted.reduce((s, v) => s + v.lines.reduce((x, l) => x + l.credit, 0), 0) };
  res.json(out);
}));

/* ------------------------- customer-facing registers ------------------------- */

accountingRouter.get("/customer-ledger", requirePermission("accounting:view"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const { customerId } = z.object({ customerId: z.string().uuid("Choose a customer") }).parse(req.query);
  const c = (await db().query<{ id: string; customer_no: string; party_name: string }>("SELECT id, customer_no, party_name FROM customers WHERE id = $1 AND branch_id = $2", [customerId, b])).rows[0];
  if (!c) throw new HttpError(404, "Not found");
  const today = await todayIST();
  const inst = (await db().query<{ due: string; amount: string; seq: number; account_no: string; id: string }>(
    `SELECT i.due_date::text AS due, i.amount, i.seq, f.account_no, i.id FROM finance_installments i JOIN finance_accounts f ON f.id = i.account_id
      WHERE f.customer_id = $1 AND f.branch_id = $2 AND f.status <> 'pending' AND i.due_date <= $3`, [customerId, b, today])).rows;
  const rec = (await db().query<{ id: string; date: string; no: string; amount: string; status: string; account_no: string; mode: string }>(
    `SELECT r.id, r.receipt_date::text AS date, r.receipt_no AS no, r.amount, r.status, f.account_no, r.payment_mode AS mode FROM receipts r JOIN finance_accounts f ON f.id = r.account_id
      WHERE r.customer_id = $1 AND r.branch_id = $2`, [customerId, b])).rows;
  const future = n((await db().query<{ s: string }>(
    `SELECT COALESCE(sum(i.amount),0) AS s FROM finance_installments i JOIN finance_accounts f ON f.id = i.account_id WHERE f.customer_id=$1 AND f.branch_id=$2 AND f.status IN ('active','defaulted','seized') AND i.due_date > $3`, [customerId, b, today])).rows[0]!.s);
  type Item = Omit<CustomerLedgerRow, "balance">;
  const items: Item[] = [
    ...inst.map((i): Item => ({ date: i.due, kind: "installment", ref: `Installment ${i.seq}`, refId: null, accountNo: i.account_no, detail: "Installment due", debit: n(i.amount), credit: 0, reversed: false })),
    ...rec.map((r): Item => ({ date: r.date, kind: "receipt", ref: r.no, refId: r.id, accountNo: r.account_no, detail: `Received (${r.mode})`, debit: 0, credit: n(r.amount), reversed: r.status === "reversed" })),
  ].sort((a, b2) => (a.date === b2.date ? (a.kind === b2.kind ? a.ref.localeCompare(b2.ref, undefined, { numeric: true }) : a.kind === "installment" ? -1 : 1) : a.date < b2.date ? -1 : 1));
  let bal = 0, dem = 0, recd = 0;
  const rows: CustomerLedgerRow[] = items.map((it) => {
    if (!it.reversed) { bal += it.debit - it.credit; dem += it.debit; recd += it.credit; }
    return { ...it, balance: bal };
  });
  const out: CustomerLedger = { customer: { id: c.id, customerNo: c.customer_no, name: c.party_name }, asOf: today, rows, totalDemanded: dem, totalReceived: recd, dueBalance: bal, notYetDue: future };
  res.json(out);
}));

const listQuery = z.object({ search: z.string().trim().max(100).optional(), sort: z.string().default("accountNo"), ...pageParams });
accountingRouter.get("/outstanding", requirePermission("accounting:view"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const q = listQuery.parse(req.query);
  const where = ["f.branch_id = $1", "f.status IN ('active','defaulted','seized')"]; const params: unknown[] = [b];
  if (q.search) { params.push(`%${escapeLike(q.search)}%`); where.push(`(f.account_no ILIKE $${params.length} OR c.party_name ILIKE $${params.length} OR c.customer_no ILIKE $${params.length})`); }
  const BASE = `FROM finance_accounts f JOIN customers c ON c.id = f.customer_id JOIN vehicles v ON v.id = f.vehicle_id
    LEFT JOIN LATERAL (SELECT COALESCE(sum(i.paid_amount),0) AS received, COALESCE(sum(i.amount - i.paid_amount) FILTER (WHERE i.due_date < ${TODAY}),0) AS overdue FROM finance_installments i WHERE i.account_id = f.id) x ON true
    WHERE ${where.join(" AND ")}`;
  const sorts: Record<string, string> = { accountNo: "f.account_no", customerName: "lower(c.party_name)", outstanding: "(f.total_payable - x.received)", overdue: "x.overdue", totalPayable: "f.total_payable" };
  const agg = (await db().query<{ c: string; o: string; od: string }>(`SELECT count(*) AS c, COALESCE(sum(f.total_payable - x.received),0) AS o, COALESCE(sum(x.overdue),0) AS od ${BASE}`, params)).rows[0]!;
  const csv = wantCsv(req);
  const p2 = csv ? params : [...params, q.pageSize, (q.page - 1) * q.pageSize];
  const rows = (await db().query<{ id: string; account_no: string; customer_id: string; party_name: string; veh: string; status: string; total_payable: string; received: string; overdue: string }>(
    `SELECT f.id, f.account_no, f.customer_id, c.party_name, v.manufacturer || ' ' || v.model AS veh, f.status, f.total_payable, x.received, x.overdue ${BASE}
      ORDER BY ${sorts[q.sort] ?? "f.account_no"} ${q.dir === "desc" ? "DESC" : "ASC"}, f.account_no ${csv ? `LIMIT ${EXPORT_LIMIT}` : `LIMIT $${p2.length - 1} OFFSET $${p2.length}`}`, p2)).rows;
  const mapped: OutstandingRow[] = rows.map((r) => ({ accountId: r.id, accountNo: r.account_no, customerId: r.customer_id, customerName: r.party_name, vehicleLabel: r.veh, status: r.status, totalPayable: n(r.total_payable), received: n(r.received), outstanding: n(r.total_payable) - n(r.received), overdue: n(r.overdue) }));
  if (csv) {
    await exportGuard(req, "outstanding balances", mapped.length, b);
    sendCsv(res, "outstanding-balances.csv", ["Account No", "Customer", "Vehicle", "Status", "Total payable", "Received", "Outstanding", "Overdue"],
      mapped.map((r) => [r.accountNo, r.customerName, r.vehicleLabel, r.status, ...[r.totalPayable, r.received, r.outstanding, r.overdue].map(paiseToDecimal)]));
    return;
  }
  res.json({ rows: mapped, total: n(agg.c), totalOutstanding: n(agg.o), totalOverdue: n(agg.od), page: q.page, pageSize: q.pageSize });
}));

accountingRouter.get("/closures", requirePermission("accounting:view"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const q = listQuery.extend({ sort: z.string().default("closedOn"), dir: z.enum(["asc", "desc"]).default("desc") }).parse(req.query);
  const where = ["f.branch_id = $1", "f.status = 'closed'"]; const params: unknown[] = [b];
  if (q.search) { params.push(`%${escapeLike(q.search)}%`); where.push(`(f.account_no ILIKE $${params.length} OR c.party_name ILIKE $${params.length})`); }
  const BASE = `FROM finance_accounts f JOIN customers c ON c.id = f.customer_id JOIN vehicles v ON v.id = f.vehicle_id
    LEFT JOIN LATERAL (SELECT COALESCE(sum(i.paid_amount),0) AS received FROM finance_installments i WHERE i.account_id = f.id) x ON true WHERE ${where.join(" AND ")}`;
  const sorts: Record<string, string> = { accountNo: "f.account_no", customerName: "lower(c.party_name)", closedOn: "f.closed_at", financeDate: "f.finance_date" };
  const total = n((await db().query<{ c: string }>(`SELECT count(*) AS c ${BASE}`, params)).rows[0]!.c);
  const csv = wantCsv(req);
  const p2 = csv ? params : [...params, q.pageSize, (q.page - 1) * q.pageSize];
  const rows = (await db().query<{ id: string; account_no: string; party_name: string; veh: string; finance_date: string; closed_on: string; total_payable: string; received: string }>(
    `SELECT f.id, f.account_no, c.party_name, v.manufacturer || ' ' || v.model AS veh, f.finance_date::text AS finance_date, (f.closed_at AT TIME ZONE 'Asia/Kolkata')::date::text AS closed_on, f.total_payable, x.received ${BASE}
      ORDER BY ${sorts[q.sort] ?? "f.closed_at"} ${q.dir === "asc" ? "ASC" : "DESC"}, f.account_no ${csv ? `LIMIT ${EXPORT_LIMIT}` : `LIMIT $${p2.length - 1} OFFSET $${p2.length}`}`, p2)).rows;
  const mapped: ClosureRow[] = rows.map((r) => ({ accountId: r.id, accountNo: r.account_no, customerName: r.party_name, vehicleLabel: r.veh, financeDate: r.finance_date, closedOn: r.closed_on, totalPayable: n(r.total_payable), received: n(r.received) }));
  if (csv) {
    await exportGuard(req, "account closure details", mapped.length, b);
    sendCsv(res, "account-closure.csv", ["Account No", "Customer", "Vehicle", "Finance date", "Closed on", "Total payable", "Received"], mapped.map((r) => [r.accountNo, r.customerName, r.vehicleLabel, r.financeDate, r.closedOn, paiseToDecimal(r.totalPayable), paiseToDecimal(r.received)]));
    return;
  }
  res.json({ rows: mapped, total, page: q.page, pageSize: q.pageSize });
}));

