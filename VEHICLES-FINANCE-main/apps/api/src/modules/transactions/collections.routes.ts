import { Router, type Request } from "express";
import { z } from "zod";
import { paiseToDecimal, type AgentPerformance, type CollectionOverview, type DemandCollection, type DueRow } from "@vfe/shared";
import { db } from "../../db/pool.js";
import { sendCsv } from "../../http/csv.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent, requirePermission, resolveBranch } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";

const TODAY = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
const EXPORT_LIMIT = 10_000;
const n = (v: string | number | null): number => Number(v ?? 0);
const requireBranch = (req: Request): string => {
  if (!req.branchId) throw new HttpError(400, "Select a branch first");
  return req.branchId;
};
const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const dateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").refine((s) => !Number.isNaN(new Date(`${s}T00:00:00Z`).getTime()) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s, "Not a real date");

/** Installments that are still owed on accounts that are live (not pending, not closed). */
const LIVE = "f.status IN ('active','defaulted','seized')";

export const collectionsRouter = Router();
collectionsRouter.use(authenticate, requirePasswordCurrent, resolveBranch);

collectionsRouter.get("/overview", requirePermission("collections:view"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const { rows } = await db().query<Record<string, string>>(
    `WITH t AS (SELECT ${TODAY} AS d)
     SELECT t.d::text AS today,
       (SELECT COALESCE(sum(amount),0) FROM receipts WHERE branch_id=$1 AND status='posted' AND receipt_date = t.d) AS collected_today,
       (SELECT count(*) FROM receipts WHERE branch_id=$1 AND status='posted' AND receipt_date = t.d) AS receipts_today,
       (SELECT COALESCE(sum(amount),0) FROM receipts WHERE branch_id=$1 AND status='posted' AND receipt_date >= date_trunc('month', t.d) AND receipt_date <= t.d) AS month_collected,
       x.due_today, x.due_today_count, x.up7, x.up7_count, x.od, x.od_count, x.od_accounts
     FROM t, LATERAL (
       SELECT COALESCE(sum(i.amount - i.paid_amount) FILTER (WHERE i.due_date = t.d),0) AS due_today,
              count(*) FILTER (WHERE i.due_date = t.d) AS due_today_count,
              COALESCE(sum(i.amount - i.paid_amount) FILTER (WHERE i.due_date > t.d AND i.due_date <= t.d + 7),0) AS up7,
              count(*) FILTER (WHERE i.due_date > t.d AND i.due_date <= t.d + 7) AS up7_count,
              COALESCE(sum(i.amount - i.paid_amount) FILTER (WHERE i.due_date < t.d),0) AS od,
              count(*) FILTER (WHERE i.due_date < t.d) AS od_count,
              count(DISTINCT f.id) FILTER (WHERE i.due_date < t.d) AS od_accounts
         FROM finance_installments i JOIN finance_accounts f ON f.id = i.account_id
        WHERE f.branch_id = $1 AND ${LIVE} AND i.paid_amount < i.amount) x`, [b]);
  const r = rows[0]!;
  const out: CollectionOverview = {
    today: r.today!, collectedToday: n(r.collected_today!), receiptsToday: n(r.receipts_today!), dueToday: n(r.due_today!), dueTodayCount: n(r.due_today_count!),
    upcoming7: n(r.up7!), upcoming7Count: n(r.up7_count!), overdue: n(r.od!), overdueCount: n(r.od_count!), overdueAccounts: n(r.od_accounts!), monthCollected: n(r.month_collected!),
  };
  res.json(out);
}));

const dueQuery = z.object({
  from: dateParam.optional(),
  to: dateParam.optional(),
  overdueOnly: z.enum(["true"]).optional(),
  search: z.string().trim().max(100).optional(),
  sort: z.string().max(40).optional(),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const DUE_SORTS: Record<string, string> = { dueDate: "i.due_date", customerName: "lower(c.party_name)", accountNo: "f.account_no", remaining: "(i.amount - i.paid_amount)", daysOverdue: "i.due_date" };

function dueList(req: Request) {
  const q = dueQuery.parse(req.query);
  const params: unknown[] = [requireBranch(req)];
  const where = ["f.branch_id = $1", LIVE, "i.paid_amount < i.amount"];
  if (q.overdueOnly) where.push(`i.due_date < ${TODAY}`);
  if (q.from) { params.push(q.from); where.push(`i.due_date >= $${params.length}`); }
  // Without an end date the list shows everything already due (today and earlier).
  if (q.to) { params.push(q.to); where.push(`i.due_date <= $${params.length}`); } else if (!q.overdueOnly) where.push(`i.due_date <= ${TODAY}`);
  if (q.search) {
    params.push(`%${escapeLike(q.search)}%`);
    const t = `$${params.length}`;
    where.push(`(f.account_no ILIKE ${t} OR c.party_name ILIKE ${t} OR c.customer_no ILIKE ${t} OR c.mobile ILIKE ${t} OR v.vehicle_no ILIKE ${t})`);
  }
  const known = q.sort && DUE_SORTS[q.sort];
  const desc = q.sort === "daysOverdue" ? q.dir !== "desc" : q.dir === "desc";
  const orderBy = `${known || "i.due_date"} ${known ? (desc ? "DESC" : "ASC") : "ASC"}, f.account_no, i.seq`;
  const base = `FROM finance_installments i JOIN finance_accounts f ON f.id = i.account_id JOIN customers c ON c.id = f.customer_id JOIN vehicles v ON v.id = f.vehicle_id WHERE ${where.join(" AND ")}`;
  return { q, params, base, orderBy };
}
const DUE_COLS = `i.id, f.id AS account_id, f.account_no, c.id AS customer_id, c.party_name, c.mobile, v.manufacturer || ' ' || v.model AS vehicle_label, i.seq, i.due_date::text AS due_date,
  i.amount, (i.amount - i.paid_amount) AS remaining, GREATEST(${TODAY} - i.due_date, 0) AS days_overdue`;
interface DueDb { id: string; account_id: string; account_no: string; customer_id: string; party_name: string; mobile: string | null; vehicle_label: string; seq: number; due_date: string; amount: string; remaining: string; days_overdue: number }
const toDue = (r: DueDb): DueRow => ({ installmentId: r.id, accountId: r.account_id, accountNo: r.account_no, customerId: r.customer_id, customerName: r.party_name, mobile: r.mobile,
  vehicleLabel: r.vehicle_label, seq: r.seq, dueDate: r.due_date, amount: n(r.amount), remaining: n(r.remaining), daysOverdue: Number(r.days_overdue) });

collectionsRouter.get("/due-list", requirePermission("collections:view"), asyncHandler(async (req, res) => {
  const { q, params, base, orderBy } = dueList(req);
  const [rows, agg] = await Promise.all([
    db().query<DueDb>(`SELECT ${DUE_COLS} ${base} ORDER BY ${orderBy} LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`, params),
    db().query<{ n: string; total: string }>(`SELECT count(*) AS n, COALESCE(sum(i.amount - i.paid_amount),0) AS total ${base}`, params),
  ]);
  res.json({ rows: rows.rows.map(toDue), total: Number(agg.rows[0]!.n), totalRemaining: n(agg.rows[0]!.total), page: q.page, pageSize: q.pageSize });
}));

collectionsRouter.get("/due-list/export", requirePermission("collections:export"), asyncHandler(async (req, res) => {
  const { params, base, orderBy } = dueList(req);
  const { rows } = await db().query<DueDb>(`SELECT ${DUE_COLS} ${base} ORDER BY ${orderBy} LIMIT ${EXPORT_LIMIT}`, params);
  await audit({ userId: req.user!.id, branchId: req.branchId ?? null, action: "export", entity: "due_list", after: { rows: rows.length }, ip: clientIp(req) });
  sendCsv(res, "due-list.csv", ["Account No", "Customer", "Mobile", "Vehicle", "Installment No", "Due Date", "Installment Amount", "Remaining", "Days Overdue"],
    rows.map((r) => [r.account_no, r.party_name, r.mobile, r.vehicle_label, r.seq, r.due_date, paiseToDecimal(n(r.amount)), paiseToDecimal(n(r.remaining)), r.days_overdue]));
}));

const periodQuery = z.object({ from: dateParam.optional(), to: dateParam.optional() });
async function period(req: Request): Promise<{ from: string; to: string }> {
  const q = periodQuery.parse(req.query);
  const d = (await db().query<{ first: string; today: string }>(`SELECT date_trunc('month', ${TODAY})::date::text AS first, ${TODAY}::text AS today`)).rows[0]!;
  const from = q.from ?? d.first;
  const to = q.to ?? d.today;
  if (to < from) throw new HttpError(400, "The end date cannot be before the start date", { field: "to" });
  if ((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000 > 366) throw new HttpError(400, "Choose a period of at most one year", { field: "to" });
  return { from, to };
}

collectionsRouter.get("/demand", requirePermission("collections:view"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const { from, to } = await period(req);
  // Per installment due by the end of the period: what was already paid before it started, and what was paid inside it.
  const { rows } = await db().query<{ bf: string; due: string; collected: string; pending: string; advance: string; od: string }>(
    `WITH x AS (
       SELECT i.id, i.amount, i.due_date,
         COALESCE((SELECT sum(a.amount) FROM receipt_allocations a JOIN receipts r ON r.id = a.receipt_id WHERE a.installment_id = i.id AND r.status = 'posted' AND r.receipt_date < $2), 0) AS paid_before,
         COALESCE((SELECT sum(a.amount) FROM receipt_allocations a JOIN receipts r ON r.id = a.receipt_id WHERE a.installment_id = i.id AND r.status = 'posted' AND r.receipt_date BETWEEN $2 AND $3), 0) AS paid_in
       FROM finance_installments i JOIN finance_accounts f ON f.id = i.account_id
      WHERE f.branch_id = $1 AND f.status <> 'pending' AND i.due_date <= $3)
     SELECT COALESCE(sum(amount - paid_before) FILTER (WHERE due_date < $2), 0) AS bf,
            COALESCE(sum(amount - paid_before) FILTER (WHERE due_date >= $2), 0) AS due,
            COALESCE(sum(paid_in), 0) AS collected,
            count(*) FILTER (WHERE amount - paid_before - paid_in > 0) AS pending,
            (SELECT COALESCE(sum(a.amount),0) FROM receipt_allocations a JOIN receipts r ON r.id = a.receipt_id JOIN finance_installments i ON i.id = a.installment_id JOIN finance_accounts f ON f.id = i.account_id
              WHERE f.branch_id = $1 AND r.status = 'posted' AND r.receipt_date BETWEEN $2 AND $3 AND i.due_date > $3) AS advance,
            (SELECT COALESCE(sum(i.amount - i.paid_amount),0) FROM finance_installments i JOIN finance_accounts f ON f.id = i.account_id
              WHERE f.branch_id = $1 AND ${LIVE} AND i.paid_amount < i.amount AND i.due_date < ${TODAY}) AS od
       FROM x`, [b, from, to]);
  const r = rows[0]!;
  const bf = n(r.bf), due = n(r.due), collected = n(r.collected);
  const total = bf + due;
  const out: DemandCollection = {
    from, to, arrearsBroughtForward: bf, dueInPeriod: due, totalDemand: total, collected, advance: n(r.advance), remaining: total - collected,
    percentage: total > 0 ? Math.round((collected / total) * 1000) / 10 : null, pendingInstallments: Number(r.pending), overdueAmount: n(r.od),
  };
  res.json(out);
}));

collectionsRouter.get("/agents", requirePermission("collections:view"), asyncHandler(async (req, res) => {
  const b = requireBranch(req);
  const { from, to } = await period(req);
  const { rows } = await db().query<{ id: string; full_name: string; receipts: string; collected: string; reversed: string }>(
    `SELECT u.id, u.full_name, count(*) FILTER (WHERE r.status = 'posted') AS receipts,
            COALESCE(sum(r.amount) FILTER (WHERE r.status = 'posted'), 0) AS collected, count(*) FILTER (WHERE r.status = 'reversed') AS reversed
       FROM receipts r JOIN users u ON u.id = r.collected_by
      WHERE r.branch_id = $1 AND r.receipt_date BETWEEN $2 AND $3
      GROUP BY u.id, u.full_name ORDER BY collected DESC, u.full_name`, [b, from, to]);
  const agents: AgentPerformance[] = rows.map((r) => ({ userId: r.id, name: r.full_name, receipts: Number(r.receipts), collected: n(r.collected), reversed: Number(r.reversed) }));
  res.json({ from, to, agents, totalCollected: agents.reduce((s, a) => s + a.collected, 0), totalReceipts: agents.reduce((s, a) => s + a.receipts, 0) });
}));
