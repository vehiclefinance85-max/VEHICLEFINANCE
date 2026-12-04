import { Router } from "express";
import { z } from "zod";
import { INSURANCE_DUE_SOON_DAYS, hasPermission, isRealDate, type DashboardData } from "@vfe/shared";
import { db } from "../../db/pool.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, requirePasswordCurrent, requirePermission, resolveBranch } from "../../http/middleware.js";

const TODAY = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
const LIVE = "f.status IN ('active','defaulted','seized')";
const dateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").refine(isRealDate, "Not a real date");
const n = (v: string | number | null | undefined): number => Number(v ?? 0);

export const dashboardRouter = Router();
dashboardRouter.use(authenticate, requirePasswordCurrent, resolveBranch);

dashboardRouter.get("/", requirePermission("dashboard:view"), asyncHandler(async (req, res) => {
  if (!req.branchId) throw new HttpError(400, "Select a branch first");
  const b = req.branchId;
  const role = req.user!.role;
  const can = (p: Parameters<typeof hasPermission>[1]) => hasPermission(role, p);
  const q = async <T extends Record<string, string>>(sql: string, params: unknown[] = [b]): Promise<T[]> => (await db().query<T>(sql, params)).rows;
  const today = (await q<{ d: string }>(`SELECT ${TODAY}::text AS d`, []))[0]!.d;
  const query = z.object({ from: dateParam.optional(), to: dateParam.optional() }).parse(req.query);
  const to = query.to ?? today;
  const from = query.from ?? (await q<{ d: string }>("SELECT ($1::date - 29)::text AS d", [to]))[0]!.d;
  if (from > to) throw new HttpError(400, "The end date cannot be before the start date");
  const span = n((await q<{ d: string }>("SELECT ($2::date - $1::date)::text AS d", [from, to]))[0]!.d);
  if (span > 730) throw new HttpError(400, "Choose a range of two years or less");
  const byMonth = span > 62;
  const out: DashboardData = { asOf: today, period: { from, to } };

  if (can("finance:view")) {
    const r = (await q(
      `SELECT count(*) FILTER (WHERE f.status='active') AS active, count(*) FILTER (WHERE f.status='pending') AS pending,
              count(*) FILTER (WHERE f.status='defaulted') AS defaulted, count(*) FILTER (WHERE f.status='seized') AS seized,
              COALESCE(sum(f.finance_amount) FILTER (WHERE ${LIVE}),0) AS financed,
              COALESCE(sum(f.total_payable - (SELECT COALESCE(sum(i.paid_amount),0) FROM finance_installments i WHERE i.account_id=f.id)) FILTER (WHERE ${LIVE}),0) AS outstanding
         FROM finance_accounts f WHERE f.branch_id=$1`))[0]!;
    const dis = (await q(
      `SELECT count(*) AS c, COALESCE(sum(finance_amount),0) AS s FROM finance_accounts
        WHERE branch_id=$1 AND activated_at IS NOT NULL AND (activated_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $2 AND $3`, [b, from, to]))[0]!;
    out.period.disbursed = n(dis.s); out.period.disbursedAccounts = n(dis.c);
    out.portfolio = { activeAccounts: n(r.active), pendingAccounts: n(r.pending), defaultedAccounts: n(r.defaulted), seizedAccounts: n(r.seized), financed: n(r.financed), outstanding: n(r.outstanding) };
  }

  if (can("collections:view") && can("finance:view")) {
    const o = (await q(
      `SELECT (SELECT COALESCE(sum(amount),0) FROM receipts WHERE branch_id=$1 AND status='posted' AND receipt_date=${TODAY}) AS today,
              (SELECT count(*) FROM receipts WHERE branch_id=$1 AND status='posted' AND receipt_date=${TODAY}) AS today_n,
              (SELECT COALESCE(sum(amount),0) FROM receipts WHERE branch_id=$1 AND status='posted' AND receipt_date >= date_trunc('month', ${TODAY}) AND receipt_date <= ${TODAY}) AS month,
              COALESCE(sum(i.amount-i.paid_amount) FILTER (WHERE i.due_date=${TODAY}),0) AS due_today,
              COALESCE(sum(i.amount-i.paid_amount) FILTER (WHERE i.due_date<${TODAY}),0) AS od,
              count(DISTINCT f.id) FILTER (WHERE i.due_date<${TODAY}) AS od_accounts
         FROM finance_installments i JOIN finance_accounts f ON f.id=i.account_id
        WHERE f.branch_id=$1 AND ${LIVE} AND i.paid_amount<i.amount`))[0]!;
    // Periods with no receipts still appear, as zero, so the chart is continuous.
    const trend = byMonth
      ? await q<{ date: string; amount: string }>(
          `SELECT m::date::text AS date, COALESCE(sum(r.amount),0) AS amount
             FROM generate_series(date_trunc('month', $2::date), date_trunc('month', $3::date), interval '1 month') m
             LEFT JOIN receipts r ON r.branch_id=$1 AND r.status='posted' AND r.receipt_date BETWEEN GREATEST(m::date, $2::date) AND LEAST((m + interval '1 month - 1 day')::date, $3::date)
            GROUP BY m ORDER BY m`, [b, from, to])
      : await q<{ date: string; amount: string }>(
          `SELECT d::date::text AS date, COALESCE(sum(r.amount),0) AS amount
             FROM generate_series($2::date, $3::date, interval '1 day') d
             LEFT JOIN receipts r ON r.branch_id=$1 AND r.status='posted' AND r.receipt_date = d::date
            GROUP BY d ORDER BY d`, [b, from, to]);
    const inPeriod = (await q(`SELECT COALESCE(sum(amount),0) AS s, count(*) AS c FROM receipts WHERE branch_id=$1 AND status='posted' AND receipt_date BETWEEN $2 AND $3`, [b, from, to]))[0]!;
    out.period.collected = n(inPeriod.s); out.period.receipts = n(inPeriod.c);
    const upcoming = await q(
      `SELECT f.id, f.account_no, c.party_name, i.due_date::text AS due, (i.amount - i.paid_amount) AS remaining
         FROM finance_installments i JOIN finance_accounts f ON f.id=i.account_id JOIN customers c ON c.id=f.customer_id
        WHERE f.branch_id=$1 AND ${LIVE} AND i.paid_amount < i.amount AND i.due_date > ${TODAY} AND i.due_date <= ${TODAY} + 7
        ORDER BY i.due_date, f.account_no LIMIT 5`);
    const top = await q(
      `SELECT f.id, f.account_no, c.party_name, sum(i.amount-i.paid_amount) AS overdue, max(${TODAY} - i.due_date) AS oldest
         FROM finance_installments i JOIN finance_accounts f ON f.id=i.account_id JOIN customers c ON c.id=f.customer_id
        WHERE f.branch_id=$1 AND ${LIVE} AND i.paid_amount<i.amount AND i.due_date<${TODAY}
        GROUP BY f.id, f.account_no, c.party_name ORDER BY overdue DESC, f.account_no LIMIT 5`);
    const recent = await q(
      `SELECT r.id, r.receipt_no, r.receipt_date::text AS receipt_date, c.party_name, r.amount, r.payment_mode
         FROM receipts r JOIN customers c ON c.id=r.customer_id
        WHERE r.branch_id=$1 AND r.status='posted' ORDER BY r.created_at DESC LIMIT 5`);
    out.collections = {
      collectedToday: n(o.today), receiptsToday: n(o.today_n), collectedMonth: n(o.month), dueToday: n(o.due_today), overdue: n(o.od), overdueAccounts: n(o.od_accounts),
      trend: trend.map((t) => ({ date: t.date, amount: n(t.amount) })), trendBy: byMonth ? "month" : "day",
      upcoming: upcoming.map((t) => ({ accountId: t.id!, accountNo: t.account_no!, customerName: t.party_name!, dueDate: t.due!, remaining: n(t.remaining) })),
      topOverdue: top.map((t) => ({ accountId: t.id!, accountNo: t.account_no!, customerName: t.party_name!, overdue: n(t.overdue), oldestDays: n(t.oldest) })),
      recentReceipts: recent.map((t) => ({ id: t.id!, receiptNo: t.receipt_no!, receiptDate: t.receipt_date!, customerName: t.party_name!, amount: n(t.amount), paymentMode: t.payment_mode! })),
    };
  }

  if (can("customers:view")) {
    out.customers = { total: n((await q("SELECT count(*) AS c FROM customers WHERE branch_id=$1"))[0]!.c) };
    out.period.newCustomers = n((await q("SELECT count(*) AS c FROM customers WHERE branch_id=$1 AND (created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $2 AND $3", [b, from, to]))[0]!.c);
  }
  if (can("vehicles:view")) {
    const v = (await q(
      `SELECT count(*) AS total,
              count(*) FILTER (WHERE status='active' AND insurance_due_date < ${TODAY}) AS expired,
              count(*) FILTER (WHERE status='active' AND insurance_due_date BETWEEN ${TODAY} AND ${TODAY} + ${INSURANCE_DUE_SOON_DAYS}) AS soon
         FROM vehicles WHERE branch_id=$1`))[0]!;
    out.vehicles = { total: n(v.total), insuranceExpired: n(v.expired), insuranceDueSoon: n(v.soon) };
  }
  if (can("finance:view")) {
    const r = (await q(`SELECT count(*) FILTER (WHERE status NOT IN ('released','settled')) AS open, count(*) FILTER (WHERE status IN ('seized','in_yard')) AS seized FROM recovery_cases WHERE branch_id=$1`))[0]!;
    out.recovery = { open: n(r.open), seized: n(r.seized) };
  }
  res.json(out);
}));
