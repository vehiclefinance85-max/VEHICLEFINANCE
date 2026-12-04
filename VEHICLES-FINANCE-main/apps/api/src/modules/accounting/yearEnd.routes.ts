import { Router, type Request } from "express";
import type pg from "pg";
import { z } from "zod";
import {
  closeYearSchema,
  isRealDate,
  openingBalanceSchema,
  paiseToDecimal,
  reopenYearSchema,
  reverseSchema,
  type BalanceSheet,
  type LedgerNature,
  type OpeningBalance,
  type ProfitLoss,
  type StatementRow,
  type YearEnd,
  type YearEndRow,
} from "@vfe/shared";
import { db, withTransaction } from "../../db/pool.js";
import { sendCsv } from "../../http/csv.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent, requirePermission, resolveBranch } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";
import { assertPeriodOpen, fyLabel, fyOf } from "./periodLock.js";

const TODAY = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
const n = (v: string | number | null | undefined): number => Number(v ?? 0);
const dateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").refine(isRealDate, "Not a real date");
const requireBranch = (req: Request): string => {
  if (!req.branchId) throw new HttpError(400, "Select a branch first");
  return req.branchId;
};
const todayIST = async (): Promise<string> => (await db().query<{ d: string }>(`SELECT ${TODAY}::text AS d`)).rows[0]!.d;
const wantCsv = (req: Request): boolean => req.query.format === "csv";
async function exportGuard(req: Request, what: string, rows: number, branchId: string): Promise<void> {
  const { hasPermission } = await import("@vfe/shared");
  if (!hasPermission(req.user!.role, "accounting:export")) throw new HttpError(403, "You do not have permission to do this");
  await audit({ userId: req.user!.id, branchId, action: "export", entity: "accounting_report", after: { report: what, rows }, ip: clientIp(req) });
}

export const yearEndRouter = Router();
yearEndRouter.use(authenticate, requirePasswordCurrent, resolveBranch);

/* ---------------------------- profit and loss ---------------------------- */

async function profitLoss(client: pg.Pool | pg.PoolClient, branchId: string, from: string, to: string): Promise<ProfitLoss> {
  // Closing entries are left out, so a closed year still shows what it earned and spent.
  const { rows } = await client.query<{ id: string; code: string; name: string; nature: LedgerNature; net: string }>(
    `SELECT a.id, a.code, a.name, a.nature, sum(l.credit - l.debit) AS net
       FROM ledger_accounts a
       JOIN voucher_lines l ON l.account_id = a.id
       JOIN vouchers v ON v.id = l.voucher_id AND v.branch_id = $1 AND v.status = 'posted' AND v.voucher_type <> 'closing' AND v.voucher_date BETWEEN $2 AND $3
      WHERE a.nature IN ('income','expense')
      GROUP BY a.id, a.code, a.name, a.nature HAVING sum(l.credit - l.debit) <> 0 ORDER BY a.code`, [branchId, from, to]);
  const income: StatementRow[] = [], expense: StatementRow[] = [];
  for (const r of rows) {
    const row = { accountId: r.id, code: r.code, name: r.name, amount: r.nature === "income" ? n(r.net) : -n(r.net) };
    (r.nature === "income" ? income : expense).push(row);
  }
  const totalIncome = income.reduce((s, r) => s + r.amount, 0), totalExpense = expense.reduce((s, r) => s + r.amount, 0);
  return { from, to, income, expense, totalIncome, totalExpense, netProfit: totalIncome - totalExpense };
}

const periodQuery = z.object({ from: dateParam.optional(), to: dateParam.optional() });
yearEndRouter.get("/profit-loss", requirePermission("accounting:view"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const q = periodQuery.parse(req.query);
  const to = q.to ?? (await todayIST());
  const from = q.from ?? `${fyOf(to)}-04-01`;
  if (from > to) throw new HttpError(400, "The end date cannot be before the start date");
  const r = await profitLoss(db(), b, from, to);
  if (wantCsv(req)) {
    await exportGuard(req, "profit and loss", r.income.length + r.expense.length, b);
    sendCsv(res, "profit-and-loss.csv", ["Section", "Code", "Account", "Amount"], [
      ...r.income.map((x) => ["Income", x.code, x.name, paiseToDecimal(x.amount)]), ["Income", "", "Total income", paiseToDecimal(r.totalIncome)],
      ...r.expense.map((x) => ["Expenditure", x.code, x.name, paiseToDecimal(x.amount)]), ["Expenditure", "", "Total expenditure", paiseToDecimal(r.totalExpense)],
      ["Result", "", r.netProfit >= 0 ? "Net profit" : "Net loss", paiseToDecimal(Math.abs(r.netProfit))],
    ]);
    return;
  }
  res.json(r);
}));

/* ------------------------------ balance sheet ------------------------------ */

yearEndRouter.get("/balance-sheet", requirePermission("accounting:view"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const q = z.object({ asOn: dateParam.optional() }).parse(req.query);
  const asOn = q.asOn ?? (await todayIST());
  const { rows } = await db().query<{ id: string; code: string; name: string; nature: LedgerNature; net: string }>(
    `SELECT a.id, a.code, a.name, a.nature, sum(l.debit - l.credit) AS net
       FROM ledger_accounts a
       JOIN voucher_lines l ON l.account_id = a.id
       JOIN vouchers v ON v.id = l.voucher_id AND v.branch_id = $1 AND v.status = 'posted' AND v.voucher_date <= $2
      GROUP BY a.id, a.code, a.name, a.nature HAVING sum(l.debit - l.credit) <> 0 ORDER BY a.code`, [b, asOn]);
  const assets: StatementRow[] = [], liabilities: StatementRow[] = [], capital: StatementRow[] = [];
  let pl = 0;
  for (const r of rows) {
    const net = n(r.net);
    if (r.nature === "asset") assets.push({ accountId: r.id, code: r.code, name: r.name, amount: net });
    else if (r.nature === "liability") liabilities.push({ accountId: r.id, code: r.code, name: r.name, amount: -net });
    else if (r.nature === "capital") capital.push({ accountId: r.id, code: r.code, name: r.name, amount: -net });
    else pl += -net; // income and expense not yet moved to Retained Earnings by a year-end closing
  }
  const sum = (x: StatementRow[]): number => x.reduce((s, r) => s + r.amount, 0);
  const totalAssets = sum(assets), totalLiabilities = sum(liabilities), totalCapital = sum(capital) + pl;
  const out: BalanceSheet = { asOn, assets, liabilities, capital, unclosedProfit: pl, totalAssets, totalLiabilities, totalCapital, totalLiabilitiesAndCapital: totalLiabilities + totalCapital, balanced: totalAssets === totalLiabilities + totalCapital };
  if (wantCsv(req)) {
    await exportGuard(req, "balance sheet", rows.length, b);
    sendCsv(res, "balance-sheet.csv", ["Section", "Code", "Account", "Amount"], [
      ...out.liabilities.map((x) => ["Liabilities", x.code, x.name, paiseToDecimal(x.amount)]),
      ...out.capital.map((x) => ["Capital and reserves", x.code, x.name, paiseToDecimal(x.amount)]),
      ["Capital and reserves", "", "Profit or loss of years not yet closed", paiseToDecimal(out.unclosedProfit)],
      ["Total", "", "Total liabilities and capital", paiseToDecimal(out.totalLiabilitiesAndCapital)],
      ...out.assets.map((x) => ["Assets", x.code, x.name, paiseToDecimal(x.amount)]),
      ["Total", "", "Total assets", paiseToDecimal(out.totalAssets)],
    ]);
    return;
  }
  res.json(out);
}));

/* ----------------------------- opening balances ----------------------------- */

interface OpeningLineDb { account_id: string; code: string; name: string; nature: LedgerNature; debit: string; credit: string }

yearEndRouter.get("/opening-balance", requirePermission("accounting:view"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const v = (await db().query<{ id: string; voucher_no: string; voucher_date: string; total: string; by: string | null }>(
    `SELECT v.id, v.voucher_no, v.voucher_date::text AS voucher_date, v.total, u.full_name AS by FROM vouchers v LEFT JOIN users u ON u.id = v.created_by
      WHERE v.branch_id = $1 AND v.voucher_type = 'opening' AND v.status = 'posted'`, [b])).rows[0];
  if (!v) { const none: OpeningBalance = { voucher: null }; res.json(none); return; }
  const lines = (await db().query<OpeningLineDb>(
    `SELECT l.account_id, a.code, a.name, a.nature, l.debit, l.credit FROM voucher_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.voucher_id = $1 ORDER BY l.seq`, [v.id])).rows;
  const out: OpeningBalance = { voucher: { id: v.id, voucherNo: v.voucher_no, date: v.voucher_date, total: n(v.total), createdByName: v.by,
    lines: lines.map((l) => ({ accountId: l.account_id, code: l.code, name: l.name, nature: l.nature, debit: n(l.debit), credit: n(l.credit) })) } };
  res.json(out);
}));

yearEndRouter.post("/opening-balance", requirePermission("accounting:create"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const input = openingBalanceSchema.parse(req.body);
  try {
    const out = await withTransaction(async (client) => {
      const seen = (await client.query<{ id: string; voucher_no: string; voucher_type: string }>("SELECT id, voucher_no, voucher_type FROM vouchers WHERE idempotency_key = $1", [input.idempotencyKey])).rows[0];
      if (seen) {
        if (seen.voucher_type !== "opening") throw new HttpError(409, "This request key was already used for a different voucher");
        return { id: seen.id, voucherNo: seen.voucher_no, replayed: true };
      }
      const today = await client.query<{ d: string }>(`SELECT ${TODAY}::text AS d`).then((r) => r.rows[0]!.d);
      if (input.date > today) throw new HttpError(400, "Date cannot be in the future", { field: "date" });
      await assertPeriodOpen(client, b, input.date);
      if ((await client.query("SELECT 1 FROM vouchers WHERE branch_id = $1 AND voucher_type = 'opening' AND status = 'posted'", [b])).rows[0])
        throw new HttpError(409, "Opening balances are already entered for this branch. Reverse them first if they must be entered again.");
      const earlier = (await client.query<{ d: string }>("SELECT min(voucher_date)::text AS d FROM vouchers WHERE branch_id = $1 AND status = 'posted' AND voucher_date < $2", [b, input.date])).rows[0]!;
      if (earlier.d) throw new HttpError(409, `This branch already has entries dated ${earlier.d.split("-").reverse().join("-")}, before the opening date. Choose an earlier 1 April.`, { field: "date" });

      const ids = input.lines.map((l) => l.accountId!);
      const accts = (await client.query<{ id: string; nature: LedgerNature; status: string; name: string }>("SELECT id, nature, status, name FROM ledger_accounts WHERE id = ANY($1::uuid[])", [ids])).rows;
      const byId = new Map(accts.map((a) => [a.id, a]));
      input.lines.forEach((l, i) => {
        const a = byId.get(l.accountId!);
        const field = `lines.${i}.accountId`;
        if (!a) throw new HttpError(400, "Account not found", { field });
        if (a.status !== "active") throw new HttpError(400, `${a.name} is inactive`, { field });
        if (a.nature === "income" || a.nature === "expense") throw new HttpError(400, "Opening balances are for assets, liabilities and capital. Profit carried from earlier years belongs in Retained Earnings.", { field });
      });
      const total = input.lines.reduce((s, l) => s + (l.debit ?? 0), 0);
      if (total <= 0) throw new HttpError(400, "Enter at least one amount", { field: "lines" });
      const no = `OB${(await client.query<{ n: string }>("SELECT nextval('opening_voucher_seq') AS n")).rows[0]!.n.padStart(6, "0")}`;
      const v = (await client.query<{ id: string }>(
        `INSERT INTO vouchers (voucher_no, voucher_type, branch_id, voucher_date, narration, total, idempotency_key, created_by) VALUES ($1,'opening',$2,$3,'Opening balances',$4,$5,$6) RETURNING id`,
        [no, b, input.date, total, input.idempotencyKey, req.user!.id])).rows[0]!;
      await client.query(
        "INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit) SELECT $1, s, a, d, c FROM unnest($2::int[], $3::uuid[], $4::bigint[], $5::bigint[]) AS t(s, a, d, c)",
        [v.id, input.lines.map((_, i) => i + 1), ids, input.lines.map((l) => l.debit ?? 0), input.lines.map((l) => l.credit ?? 0)]);
      await audit({ userId: req.user!.id, branchId: b, action: "create", entity: "voucher", entityId: v.id, after: { voucherNo: no, type: "opening", date: input.date, total, lines: input.lines.length }, ip: clientIp(req) }, client);
      return { id: v.id, voucherNo: no, replayed: false };
    });
    res.status(out.replayed ? 200 : 201).json(out);
  } catch (e) {
    if ((e as { code?: string; constraint?: string })?.code === "23505" && (e as { constraint?: string }).constraint === "vouchers_one_opening_idx")
      throw new HttpError(409, "Opening balances are already entered for this branch. Reverse them first if they must be entered again.");
    throw e;
  }
}));

yearEndRouter.post("/opening-balance/reverse", requirePermission("accounting:edit"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const { reason } = reverseSchema.parse(req.body);
  await withTransaction(async (client) => {
    const v = (await client.query<{ id: string; voucher_no: string; voucher_date: string; total: string }>(
      "SELECT id, voucher_no, voucher_date::text AS voucher_date, total FROM vouchers WHERE branch_id = $1 AND voucher_type = 'opening' AND status = 'posted' FOR UPDATE", [b])).rows[0];
    if (!v) throw new HttpError(404, "No opening balances are entered for this branch");
    await assertPeriodOpen(client, b, v.voucher_date);
    await client.query("UPDATE vouchers SET status='reversed', reversal_reason=$2, reversed_at=now(), reversed_by=$3 WHERE id=$1", [v.id, reason, req.user!.id]);
    await audit({ userId: req.user!.id, branchId: b, action: "reverse", entity: "voucher", entityId: v.id, before: { status: "posted" }, after: { status: "reversed", reason, voucherNo: v.voucher_no, total: n(v.total) }, ip: clientIp(req) }, client);
  });
  res.status(204).end();
}));

/* ------------------------------ year-end closing ------------------------------ */

interface ClosureDb { id: string; fy_start: number; voucher_id: string | null; voucher_no: string | null; net_profit: string; closed_at: Date; by: string | null }

yearEndRouter.get("/year-end", requirePermission("accounting:view"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const today = await todayIST();
  const first = (await db().query<{ d: string | null }>("SELECT min(voucher_date)::text AS d FROM vouchers WHERE branch_id = $1 AND status = 'posted'", [b])).rows[0]!.d;
  const closures = (await db().query<ClosureDb>(
    `SELECT c.id, c.fy_start, c.voucher_id, v.voucher_no, c.net_profit, c.closed_at, u.full_name AS by FROM year_closures c
       LEFT JOIN vouchers v ON v.id = c.voucher_id LEFT JOIN users u ON u.id = c.closed_by WHERE c.branch_id = $1 AND c.reopened_at IS NULL`, [b])).rows;
  const byFy = new Map(closures.map((c) => [c.fy_start, c]));
  const lastClosed = Math.max(0, ...closures.map((c) => c.fy_start));
  const current = fyOf(today);
  const years: YearEndRow[] = [];
  for (let y = first ? fyOf(first) : current; y <= current; y++) {
    const from = `${y}-04-01`, to = `${y + 1}-03-31`;
    const c = byFy.get(y);
    let status: YearEndRow["status"], reason: string | null = null, netProfit: number;
    if (c) { status = "closed"; netProfit = n(c.net_profit); }
    else {
      netProfit = (await profitLoss(db(), b, from, to)).netProfit;
      if (to >= today) { status = "running"; reason = "The year has not ended yet"; }
      else if (y > fyOf(first ?? today) && !byFy.has(y - 1)) { status = "blocked"; reason = `Close ${fyLabel(y - 1)} first`; }
      else status = "ready";
    }
    years.push({ fyStart: y, label: fyLabel(y), from, to, status, netProfit, reason,
      closure: c ? { closedAt: c.closed_at.toISOString(), closedByName: c.by, voucherId: c.voucher_id, voucherNo: c.voucher_no } : null,
      canReopen: !!c && y === lastClosed });
  }
  const out: YearEnd = { years: years.reverse() };
  res.json(out);
}));

yearEndRouter.post("/year-end/close", requirePermission("accounting:create"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const { fyStart } = closeYearSchema.parse(req.body);
  const from = `${fyStart}-04-01`, to = `${fyStart + 1}-03-31`;
  const out = await withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`yearend:${b}`]);
    const today = (await client.query<{ d: string }>(`SELECT ${TODAY}::text AS d`)).rows[0]!.d;
    if (to >= today) throw new HttpError(409, `The financial year ${fyLabel(fyStart)} has not ended yet`);
    if ((await client.query("SELECT 1 FROM year_closures WHERE branch_id = $1 AND fy_start = $2 AND reopened_at IS NULL", [b, fyStart])).rows[0]) throw new HttpError(409, `${fyLabel(fyStart)} is already closed`);
    const before = (await client.query("SELECT 1 FROM vouchers WHERE branch_id = $1 AND status = 'posted' AND voucher_date < $2 LIMIT 1", [b, from])).rows[0];
    if (before && !(await client.query("SELECT 1 FROM year_closures WHERE branch_id = $1 AND fy_start = $2 AND reopened_at IS NULL", [b, fyStart - 1])).rows[0])
      throw new HttpError(409, `Close ${fyLabel(fyStart - 1)} first`);
    if ((await client.query("SELECT 1 FROM year_closures WHERE branch_id = $1 AND fy_start > $2 AND reopened_at IS NULL", [b, fyStart])).rows[0]) throw new HttpError(409, "A later year is already closed");

    // Every income and expense balance up to the year end is cleared into Retained Earnings.
    const bal = (await client.query<{ id: string; net: string }>(
      `SELECT a.id, sum(l.debit - l.credit) AS net FROM ledger_accounts a JOIN voucher_lines l ON l.account_id = a.id
         JOIN vouchers v ON v.id = l.voucher_id AND v.branch_id = $1 AND v.status = 'posted' AND v.voucher_date <= $2
        WHERE a.nature IN ('income','expense') GROUP BY a.id HAVING sum(l.debit - l.credit) <> 0 ORDER BY a.id`, [b, to])).rows;
    const profit = -bal.reduce((s, r) => s + n(r.net), 0);
    let voucherId: string | null = null, voucherNo: string | null = null;
    if (bal.length) {
      const re = (await client.query<{ id: string }>("SELECT id FROM ledger_accounts WHERE system_key = 'retained_earnings'")).rows[0];
      if (!re) throw new Error("System ledger account 'retained_earnings' is missing");
      const lines = bal.map((r) => ({ account: r.id, debit: n(r.net) < 0 ? -n(r.net) : 0, credit: n(r.net) > 0 ? n(r.net) : 0 }));
      lines.push({ account: re.id, debit: profit < 0 ? -profit : 0, credit: profit > 0 ? profit : 0 });
      const total = lines.reduce((s, l) => s + l.debit, 0);
      voucherNo = `YC${(await client.query<{ n: string }>("SELECT nextval('closing_voucher_seq') AS n")).rows[0]!.n.padStart(6, "0")}`;
      voucherId = (await client.query<{ id: string }>(
        `INSERT INTO vouchers (voucher_no, voucher_type, branch_id, voucher_date, narration, total, created_by) VALUES ($1,'closing',$2,$3,$4,$5,$6) RETURNING id`,
        [voucherNo, b, to, `Closing of financial year ${fyLabel(fyStart)}: ${profit >= 0 ? "profit" : "loss"} moved to Retained Earnings`, total, req.user!.id])).rows[0]!.id;
      await client.query(
        "INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit) SELECT $1, s, a, d, c FROM unnest($2::int[], $3::uuid[], $4::bigint[], $5::bigint[]) AS t(s, a, d, c)",
        [voucherId, lines.map((_, i) => i + 1), lines.map((l) => l.account), lines.map((l) => l.debit), lines.map((l) => l.credit)]);
    }
    const c = (await client.query<{ id: string }>(
      "INSERT INTO year_closures (branch_id, fy_start, closed_through, voucher_id, net_profit, closed_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [b, fyStart, to, voucherId, profit, req.user!.id])).rows[0]!;
    await audit({ userId: req.user!.id, branchId: b, action: "year_closed", entity: "year_closure", entityId: c.id, after: { year: fyLabel(fyStart), netProfit: profit, voucherNo }, ip: clientIp(req) }, client);
    return { fyStart, label: fyLabel(fyStart), netProfit: profit, voucherId, voucherNo };
  });
  res.status(201).json(out);
}));

yearEndRouter.post("/year-end/reopen", requirePermission("accounting:delete"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const { fyStart, reason } = reopenYearSchema.parse(req.body);
  await withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`yearend:${b}`]);
    const c = (await client.query<{ id: string; voucher_id: string | null; net_profit: string }>("SELECT id, voucher_id, net_profit FROM year_closures WHERE branch_id = $1 AND fy_start = $2 AND reopened_at IS NULL FOR UPDATE", [b, fyStart])).rows[0];
    if (!c) throw new HttpError(404, `${fyLabel(fyStart)} is not closed`);
    if ((await client.query("SELECT 1 FROM year_closures WHERE branch_id = $1 AND fy_start > $2 AND reopened_at IS NULL", [b, fyStart])).rows[0]) throw new HttpError(409, "Reopen the later year first");
    await client.query("UPDATE year_closures SET reopened_at = now(), reopened_by = $2, reopen_reason = $3 WHERE id = $1", [c.id, req.user!.id, reason]);
    if (c.voucher_id) await client.query("UPDATE vouchers SET status='reversed', reversal_reason=$2, reversed_at=now(), reversed_by=$3 WHERE id=$1", [c.voucher_id, `Year ${fyLabel(fyStart)} reopened: ${reason}`, req.user!.id]);
    await audit({ userId: req.user!.id, branchId: b, action: "year_reopened", entity: "year_closure", entityId: c.id, before: { year: fyLabel(fyStart), netProfit: n(c.net_profit) }, after: { reason }, ip: clientIp(req) }, client);
  });
  res.status(204).end();
}));
