import { Router } from "express";
import { z } from "zod";
import {
  INSURANCE_DUE_SOON_DAYS, SEARCH_GROUP_LABELS, SEARCH_MIN_LENGTH, formatPaise, hasPermission,
  type AppNotification, type NotificationsResponse, type Permission, type SearchGroup, type SearchHit, type SearchResults,
} from "@vfe/shared";
import { db } from "../../db/pool.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, requirePasswordCurrent, resolveBranch } from "../../http/middleware.js";

/*
 * Search and notifications have no single module permission: each group is included only when the caller's role can view
 * that module, and every query is scoped to the selected branch. Both only read.
 */
const TODAY = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
const LIVE = "f.status IN ('active','defaulted','seized')";
const PER_GROUP = 5;
const n = (v: string | number | null | undefined): number => Number(v ?? 0);
const likeOf = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export const searchRouter = Router();
// Middleware is per route, not router-wide: this router is mounted at /api, and a router-level `use` would run for every other /api path.
const guard = [authenticate, requirePasswordCurrent, resolveBranch];

searchRouter.get("/search", ...guard, asyncHandler(async (req, res) => {
  if (!req.branchId) throw new HttpError(400, "Select a branch first");
  const { q } = z.object({ q: z.string().trim().min(SEARCH_MIN_LENGTH, `Type at least ${SEARCH_MIN_LENGTH} characters`).max(60) }).parse(req.query);
  const role = req.user!.role, b = req.branchId, like = likeOf(q), up = likeOf(q.toUpperCase());
  const can = (p: Permission): boolean => hasPermission(role, p);
  const run = async (group: SearchGroup, perm: Permission, sql: string, params: unknown[], map: (r: Record<string, string>) => SearchHit): Promise<SearchResults["groups"][number] | null> => {
    if (!can(perm)) return null;
    const rows = (await db().query<Record<string, string>>(sql, params)).rows;
    return rows.length ? { group, label: SEARCH_GROUP_LABELS[group], hits: rows.map(map) } : null;
  };
  const parts = await Promise.all([
    run("customers", "customers:view",
      `SELECT id, party_name, customer_no, mobile, village_town FROM customers
        WHERE branch_id=$1 AND (party_name ILIKE $2 OR customer_no ILIKE $2 OR mobile LIKE $2) ORDER BY party_name LIMIT ${PER_GROUP}`, [b, like],
      (r) => ({ id: r.id!, title: r.party_name!, subtitle: `${r.customer_no} · ${r.mobile} · ${r.village_town}`, href: `/customers/${r.id}` })),
    run("vehicles", "vehicles:view",
      `SELECT id, vehicle_no, registration_no, manufacturer, model, engine_no FROM vehicles
        WHERE branch_id=$1 AND (vehicle_no ILIKE $2 OR registration_no LIKE $3 OR engine_no LIKE $3 OR chassis_no LIKE $3) ORDER BY vehicle_no LIMIT ${PER_GROUP}`, [b, like, up],
      (r) => ({ id: r.id!, title: r.registration_no ?? r.vehicle_no!, subtitle: `${r.vehicle_no} · ${r.manufacturer} ${r.model} · ${r.engine_no}`, href: `/vehicles/${r.id}` })),
    run("accounts", "finance:view",
      `SELECT f.id, f.account_no, f.status, c.party_name FROM finance_accounts f JOIN customers c ON c.id=f.customer_id
        WHERE f.branch_id=$1 AND (f.account_no ILIKE $2 OR c.party_name ILIKE $2) ORDER BY f.account_no LIMIT ${PER_GROUP}`, [b, like],
      (r) => ({ id: r.id!, title: r.account_no!, subtitle: `${r.party_name} · ${r.status}`, href: `/finance/accounts/${r.id}` })),
    run("receipts", "transactions:view",
      `SELECT r.id, r.receipt_no, r.receipt_date::text AS d, r.amount, r.status, c.party_name FROM receipts r JOIN customers c ON c.id=r.customer_id
        WHERE r.branch_id=$1 AND (r.receipt_no ILIKE $2 OR c.party_name ILIKE $2) ORDER BY r.created_at DESC LIMIT ${PER_GROUP}`, [b, like],
      (r) => ({ id: r.id!, title: r.receipt_no!, subtitle: `${r.party_name} · ${formatPaise(n(r.amount))} · ${r.d}${r.status === "reversed" ? " · reversed" : ""}`, href: `/transactions/receipts/${r.id}` })),
    run("vouchers", "accounting:view",
      `SELECT id, voucher_no, voucher_type, voucher_date::text AS d, total, narration FROM vouchers
        WHERE branch_id=$1 AND (voucher_no ILIKE $2 OR narration ILIKE $2) ORDER BY created_at DESC LIMIT ${PER_GROUP}`, [b, like],
      (r) => ({ id: r.id!, title: r.voucher_no!, subtitle: `${formatPaise(n(r.total))} · ${r.d}${r.narration ? ` · ${r.narration}` : ""}`.slice(0, 120), href: `/transactions/vouchers/${r.id}` })),
    run("recovery", "finance:view",
      `SELECT rc.id, rc.case_no, rc.status, f.account_no, c.party_name FROM recovery_cases rc JOIN finance_accounts f ON f.id=rc.account_id JOIN customers c ON c.id=f.customer_id
        WHERE rc.branch_id=$1 AND (rc.case_no ILIKE $2 OR f.account_no ILIKE $2 OR c.party_name ILIKE $2) ORDER BY rc.case_no LIMIT ${PER_GROUP}`, [b, like],
      (r) => ({ id: r.id!, title: r.case_no!, subtitle: `${r.party_name} · ${r.account_no} · ${r.status!.replace(/_/g, " ")}`, href: `/finance/recovery/${r.id}` })),
  ]);
  const out: SearchResults = { query: q, groups: parts.filter((p): p is NonNullable<typeof p> => p !== null) };
  res.json(out);
}));

searchRouter.get("/notifications", ...guard, asyncHandler(async (req, res) => {
  if (!req.branchId) throw new HttpError(400, "Select a branch first");
  const role = req.user!.role, b = req.branchId;
  const can = (p: Permission): boolean => hasPermission(role, p);
  const one = async (sql: string): Promise<Record<string, string>> => (await db().query<Record<string, string>>(sql, [b])).rows[0]!;
  const items: AppNotification[] = [];
  const asOf = (await db().query<{ d: string }>(`SELECT ${TODAY}::text AS d`)).rows[0]!.d;

  if (can("finance:view")) {
    const od = await one(`SELECT count(DISTINCT f.id) AS accounts, COALESCE(sum(i.amount-i.paid_amount),0) AS amount FROM finance_accounts f JOIN finance_installments i ON i.account_id=f.id
                           WHERE f.branch_id=$1 AND ${LIVE} AND i.paid_amount<i.amount AND i.due_date<${TODAY}`);
    if (n(od.accounts) > 0) items.push({ key: "overdue", severity: "high", title: `${n(od.accounts)} account${n(od.accounts) === 1 ? "" : "s"} overdue`, detail: `${formatPaise(n(od.amount))} past due`, href: "/collections/due", count: n(od.accounts) });
    const today = await one(`SELECT count(DISTINCT f.id) AS accounts, COALESCE(sum(i.amount-i.paid_amount),0) AS amount FROM finance_accounts f JOIN finance_installments i ON i.account_id=f.id
                              WHERE f.branch_id=$1 AND ${LIVE} AND i.paid_amount<i.amount AND i.due_date=${TODAY}`);
    if (n(today.accounts) > 0) items.push({ key: "due_today", severity: "medium", title: `${n(today.accounts)} account${n(today.accounts) === 1 ? "" : "s"} due today`, detail: `${formatPaise(n(today.amount))} to collect`, href: "/collections/due", count: n(today.accounts) });
    const pend = await one("SELECT count(*) AS c FROM finance_accounts WHERE branch_id=$1 AND status='pending'");
    if (n(pend.c) > 0) items.push({ key: "pending_accounts", severity: "info", title: `${n(pend.c)} finance account${n(pend.c) === 1 ? "" : "s"} waiting to be activated`, detail: "Activating posts the loan to the books", href: "/finance/accounts", count: n(pend.c) });
    const rec = await one("SELECT count(*) AS c FROM recovery_cases WHERE branch_id=$1 AND status IN ('notice_issued','recovery_pending')");
    if (n(rec.c) > 0) items.push({ key: "open_recovery", severity: "medium", title: `${n(rec.c)} recovery case${n(rec.c) === 1 ? "" : "s"} open`, detail: "Notice issued or recovery pending", href: "/finance/recovery", count: n(rec.c) });
  }
  if (can("vehicles:view")) {
    const ins = await one(`SELECT count(*) FILTER (WHERE insurance_due_date < ${TODAY}) AS expired,
                                  count(*) FILTER (WHERE insurance_due_date >= ${TODAY} AND insurance_due_date <= ${TODAY} + ${INSURANCE_DUE_SOON_DAYS}) AS soon
                             FROM vehicles WHERE branch_id=$1 AND insurance_due_date IS NOT NULL`);
    if (n(ins.expired) > 0) items.push({ key: "insurance_expired", severity: "high", title: `${n(ins.expired)} vehicle insurance${n(ins.expired) === 1 ? "" : "s"} expired`, detail: "Renewal is overdue", href: "/vehicles", count: n(ins.expired) });
    if (n(ins.soon) > 0) items.push({ key: "insurance_soon", severity: "medium", title: `${n(ins.soon)} vehicle insurance${n(ins.soon) === 1 ? "" : "s"} due within ${INSURANCE_DUE_SOON_DAYS} days`, detail: "Renewal coming up", href: "/vehicles", count: n(ins.soon) });
  }
  const out: NotificationsResponse = { asOf, total: items.length, items };
  res.json(out);
}));
