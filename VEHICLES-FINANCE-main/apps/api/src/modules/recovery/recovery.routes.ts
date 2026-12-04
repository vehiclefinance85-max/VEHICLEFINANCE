import { Router, type Request } from "express";
import type pg from "pg";
import { z } from "zod";
import {
  RECOVERY_ACCOUNT_STATUSES,
  RECOVERY_STATUSES,
  RECOVERY_TRANSITIONS,
  normalizeVehicleId,
  paiseToDecimal,
  parseRecoveryAmount,
  recoveryCreateSchema,
  recoveryStatusSchema,
  recoveryUpdateSchema,
  type RecoveryDetail,
  type RecoveryListRow,
  type RecoveryStatus,
  type RecoverySummary,
} from "@vfe/shared";
import { db, withTransaction } from "../../db/pool.js";
import { sendCsv } from "../../http/csv.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent, requirePermission, resolveBranch } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";

const EXPORT_LIMIT = 10_000;
const TODAY = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
const n = (v: string | number | null): number => Number(v ?? 0);

const FROM = `FROM recovery_cases r
  JOIN finance_accounts f ON f.id = r.account_id
  JOIN customers c ON c.id = f.customer_id
  JOIN vehicles v ON v.id = f.vehicle_id
  LEFT JOIN users ro ON ro.id = r.recovery_officer_id
  LEFT JOIN LATERAL (
    SELECT COALESCE(sum(i.amount - i.paid_amount), 0) AS outstanding,
           count(*) FILTER (WHERE i.paid_amount < i.amount AND i.due_date < ${TODAY}) AS od_count,
           COALESCE(sum(i.amount - i.paid_amount) FILTER (WHERE i.due_date < ${TODAY}), 0) AS od_amount
      FROM finance_installments i WHERE i.account_id = f.id) s ON true`;
const COLS = `r.id, r.case_no, r.status, r.account_id, f.account_no, f.customer_id, c.party_name AS customer_name, f.vehicle_id,
  v.manufacturer || ' ' || v.model AS vehicle_label, v.registration_no, r.notice_date::text AS notice_date, r.reason, r.vehicle_location,
  s.outstanding, s.od_amount, s.od_count, ro.full_name AS officer_name, r.branch_id, r.recovery_officer_id, r.remarks,
  r.outstanding_at_notice, r.overdue_at_notice, r.overdue_count_at_notice, r.seized_date::text AS seized_date, r.yard_name,
  r.yard_in_date::text AS yard_in_date, r.released_date::text AS released_date, r.auction_date::text AS auction_date, r.auction_amount,
  r.settled_date::text AS settled_date, r.settlement_amount, f.status AS account_status, r.created_at`;

interface Row {
  id: string; case_no: string; status: RecoveryStatus; account_id: string; account_no: string; customer_id: string; customer_name: string;
  vehicle_id: string; vehicle_label: string; registration_no: string | null; notice_date: string; reason: string; vehicle_location: string | null;
  outstanding: string; od_amount: string; od_count: string; officer_name: string | null; branch_id: string; recovery_officer_id: string | null;
  remarks: string | null; outstanding_at_notice: string; overdue_at_notice: string; overdue_count_at_notice: number; seized_date: string | null;
  yard_name: string | null; yard_in_date: string | null; released_date: string | null; auction_date: string | null; auction_amount: string | null;
  settled_date: string | null; settlement_amount: string | null; account_status: string; created_at: Date;
}

const toList = (r: Row): RecoveryListRow => ({
  id: r.id, caseNo: r.case_no, status: r.status, accountId: r.account_id, accountNo: r.account_no, customerId: r.customer_id,
  customerName: r.customer_name, vehicleId: r.vehicle_id, vehicleLabel: r.vehicle_label, registrationNo: r.registration_no,
  noticeDate: r.notice_date, reason: r.reason, vehicleLocation: r.vehicle_location, outstanding: n(r.outstanding),
  overdueAmount: n(r.od_amount), overdueCount: n(r.od_count), recoveryOfficerName: r.officer_name,
});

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

async function loadCase(client: pg.Pool | pg.PoolClient, id: string, branchId: string, lock = false): Promise<Row | undefined> {
  if (lock) await client.query("SELECT 1 FROM recovery_cases WHERE id = $1 AND branch_id = $2 FOR UPDATE", [id, branchId]);
  return (await client.query<Row>(`SELECT ${COLS} ${FROM} WHERE r.id = $1 AND r.branch_id = $2`, [id, branchId])).rows[0];
}

async function loadDetail(client: pg.Pool | pg.PoolClient, id: string, branchId: string): Promise<RecoveryDetail | undefined> {
  const r = await loadCase(client, id, branchId);
  if (!r) return undefined;
  const ev = await client.query<{ id: string; from_status: string | null; to_status: string; event_date: string; note: string | null; location: string | null; amount: string | null; name: string | null; at: Date }>(
    `SELECT e.id, e.from_status, e.to_status, e.event_date::text AS event_date, e.note, e.location, e.amount, u.full_name AS name, e.at
       FROM recovery_events e LEFT JOIN users u ON u.id = e.by_user WHERE e.case_id = $1 ORDER BY e.at, e.id`, [id]);
  return {
    ...toList(r), branchId: r.branch_id, recoveryOfficerId: r.recovery_officer_id, remarks: r.remarks, outstandingAtNotice: n(r.outstanding_at_notice),
    overdueAtNotice: n(r.overdue_at_notice), overdueCountAtNotice: r.overdue_count_at_notice, seizedDate: r.seized_date, yardName: r.yard_name,
    yardInDate: r.yard_in_date, releasedDate: r.released_date, auctionDate: r.auction_date, auctionAmount: r.auction_amount === null ? null : n(r.auction_amount),
    settledDate: r.settled_date, settlementAmount: r.settlement_amount === null ? null : n(r.settlement_amount), accountStatus: r.account_status,
    createdAt: r.created_at.toISOString(),
    events: ev.rows.map((e) => ({ id: e.id, fromStatus: e.from_status, toStatus: e.to_status, eventDate: e.event_date, note: e.note, location: e.location, amount: e.amount === null ? null : n(e.amount), byName: e.name, at: e.at.toISOString() })),
    allowedTransitions: [...RECOVERY_TRANSITIONS[r.status]],
  };
}

async function assertOfficer(client: pg.PoolClient, officerId: string | undefined, branchId: string): Promise<void> {
  if (!officerId) return;
  const r = await client.query(
    `SELECT 1 FROM users u JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = $2
      WHERE u.id = $1 AND u.is_active AND u.role IN ('finance_officer','branch_manager','collection_agent')`, [officerId, branchId]);
  if (!r.rows[0]) throw new HttpError(400, "Recovery officer not found in this branch", { field: "recoveryOfficerId" });
}

const SORTS: Record<string, string> = {
  caseNo: "r.case_no", accountNo: "f.account_no", customerName: "lower(c.party_name)", noticeDate: "r.notice_date", status: "r.status", outstanding: "s.outstanding", createdAt: "r.created_at",
};
const listQuery = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(RECOVERY_STATUSES.map((s) => s.value) as [string, ...string[]]).optional(),
  open: z.enum(["true"]).optional(),
  accountId: z.string().uuid().optional(),
  vehicleId: z.string().uuid().optional(),
  sort: z.string().max(40).optional(),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

function buildList(req: Request) {
  const q = listQuery.parse(req.query);
  const params: unknown[] = [requireBranch(req)];
  const where = ["r.branch_id = $1"];
  if (q.search) {
    params.push(`%${escapeLike(q.search)}%`);
    const t = `$${params.length}`;
    const parts = [`r.case_no ILIKE ${t}`, `f.account_no ILIKE ${t}`, `c.party_name ILIKE ${t}`, `c.customer_no ILIKE ${t}`, `v.vehicle_no ILIKE ${t}`];
    const compact = normalizeVehicleId(q.search);
    if (compact) { params.push(`%${escapeLike(compact)}%`); parts.push(`v.registration_no ILIKE $${params.length}`); }
    where.push(`(${parts.join(" OR ")})`);
  }
  if (q.status) { params.push(q.status); where.push(`r.status = $${params.length}`); }
  if (q.open) where.push(`r.status NOT IN ('released','settled')`);
  if (q.accountId) { params.push(q.accountId); where.push(`r.account_id = $${params.length}`); }
  if (q.vehicleId) { params.push(q.vehicleId); where.push(`f.vehicle_id = $${params.length}`); }
  const known = q.sort && SORTS[q.sort];
  const orderBy = `${known || "r.created_at"} ${known ? (q.dir === "desc" ? "DESC" : "ASC") : "DESC"} NULLS LAST, r.id`;
  return { q, params, where: `WHERE ${where.join(" AND ")}`, orderBy };
}

/** Moves the finance account's own status so the two modules never disagree about a seized vehicle. */
async function moveAccount(client: pg.PoolClient, accountId: string, to: "seized" | "active", reason: string, userId: string): Promise<void> {
  const cur = (await client.query<{ status: string }>("SELECT status FROM finance_accounts WHERE id = $1 FOR UPDATE", [accountId])).rows[0]!;
  if (cur.status === to) return;
  const allowed = to === "seized" ? ["active", "defaulted"] : ["seized"];
  if (!allowed.includes(cur.status)) return;
  await client.query("UPDATE finance_accounts SET status = $1, updated_at = now() WHERE id = $2", [to, accountId]);
  await client.query("INSERT INTO finance_status_history (account_id, from_status, to_status, reason, changed_by) VALUES ($1,$2,$3,$4,$5)", [accountId, cur.status, to, reason, userId]);
}

export const recoveryRouter = Router();
recoveryRouter.use(authenticate, requirePasswordCurrent, resolveBranch);

recoveryRouter.get("/officers", requirePermission("finance:view"), asyncHandler(async (req, res) => {
  const { rows } = await db().query<{ id: string; full_name: string; role: string }>(
    `SELECT u.id, u.full_name, u.role FROM users u JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = $1
      WHERE u.is_active AND u.role IN ('finance_officer','branch_manager','collection_agent') ORDER BY u.full_name`, [requireBranch(req)]);
  res.json({ officers: rows.map((r) => ({ id: r.id, fullName: r.full_name, role: r.role })) });
}));

recoveryRouter.get("/cases/summary", requirePermission("finance:view"), asyncHandler(async (req, res) => {
  const { rows } = await db().query<{ status: RecoveryStatus; c: string }>("SELECT status, count(*) AS c FROM recovery_cases WHERE branch_id = $1 GROUP BY status", [requireBranch(req)]);
  const out = Object.fromEntries(RECOVERY_STATUSES.map((s) => [s.value, 0])) as RecoverySummary;
  for (const r of rows) out[r.status] = Number(r.c);
  res.json(out);
}));

recoveryRouter.get("/cases", requirePermission("finance:view"), asyncHandler(async (req, res) => {
  const { q, params, where, orderBy } = buildList(req);
  const [rows, count] = await Promise.all([
    db().query<Row>(`SELECT ${COLS} ${FROM} ${where} ORDER BY ${orderBy} LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`, params),
    db().query<{ n: string }>(`SELECT count(*) AS n ${FROM} ${where}`, params),
  ]);
  res.json({ rows: rows.rows.map(toList), total: Number(count.rows[0]!.n), page: q.page, pageSize: q.pageSize });
}));

recoveryRouter.get("/cases/export", requirePermission("finance:export"), asyncHandler(async (req, res) => {
  const { params, where, orderBy } = buildList(req);
  const { rows } = await db().query<Row>(`SELECT ${COLS} ${FROM} ${where} ORDER BY ${orderBy} LIMIT ${EXPORT_LIMIT}`, params);
  await audit({ userId: req.user!.id, branchId: req.branchId ?? null, action: "export", entity: "recovery_cases", after: { rows: rows.length }, ip: clientIp(req) });
  sendCsv(res, "vehicle-seizing.csv",
    ["Case No", "Account No", "Customer", "Vehicle", "Registration No", "Notice Date", "Reason", "Location", "Recovery Officer", "Outstanding", "Overdue Amount", "Overdue Installments", "Status"],
    rows.map((r) => [r.case_no, r.account_no, r.customer_name, r.vehicle_label, r.registration_no, r.notice_date, r.reason, r.vehicle_location, r.officer_name,
      paiseToDecimal(n(r.outstanding)), paiseToDecimal(n(r.od_amount)), r.od_count, r.status]));
}));

recoveryRouter.get("/cases/:id", requirePermission("finance:view"), asyncHandler(async (req, res) => {
  const d = await loadDetail(db(), parseId(req.params.id), requireBranch(req));
  if (!d) throw new HttpError(404, "Not found");
  res.json({ case: d });
}));

recoveryRouter.post("/cases", requirePermission("finance:create"), asyncHandler(async (req, res) => {
  const input = recoveryCreateSchema.parse(req.body);
  const branchId = requireBranch(req);
  try {
    const d = await withTransaction(async (client) => {
      const acc = (await client.query<{ status: string; finance_date: string; today: string }>(
        `SELECT status, finance_date::text AS finance_date, ${TODAY}::text AS today FROM finance_accounts WHERE id = $1 AND branch_id = $2 FOR UPDATE`, [input.accountId, branchId])).rows[0];
      if (!acc) throw new HttpError(400, "Finance account not found in this branch", { field: "accountId" });
      if (!(RECOVERY_ACCOUNT_STATUSES as readonly string[]).includes(acc.status)) throw new HttpError(400, `A ${acc.status} account cannot have a recovery case`, { field: "accountId" });
      if (input.noticeDate > acc.today) throw new HttpError(400, "Notice date cannot be in the future", { field: "noticeDate" });
      if (input.noticeDate < acc.finance_date) throw new HttpError(400, "Notice date cannot be before the finance date", { field: "noticeDate" });
      await assertOfficer(client, input.recoveryOfficerId, branchId);
      // Checked before taking a case number so a refused request does not leave a gap in the numbering.
      const open = await client.query("SELECT 1 FROM recovery_cases WHERE account_id = $1 AND status NOT IN ('released','settled')", [input.accountId]);
      if (open.rows[0]) throw new HttpError(409, "This account already has an open recovery case", { field: "accountId" });
      const snap = (await client.query<{ o: string; oa: string; oc: string }>(
        `SELECT COALESCE(sum(amount - paid_amount),0) AS o,
                COALESCE(sum(amount - paid_amount) FILTER (WHERE due_date < ${TODAY}),0) AS oa,
                count(*) FILTER (WHERE paid_amount < amount AND due_date < ${TODAY}) AS oc
           FROM finance_installments WHERE account_id = $1`, [input.accountId])).rows[0]!;
      const seq = await client.query<{ n: string }>("SELECT nextval('recovery_case_no_seq') AS n");
      const ins = await client.query<{ id: string }>(
        `INSERT INTO recovery_cases (case_no, branch_id, account_id, notice_date, reason, recovery_officer_id, vehicle_location, remarks,
                                     outstanding_at_notice, overdue_at_notice, overdue_count_at_notice, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [`RC${seq.rows[0]!.n.padStart(6, "0")}`, branchId, input.accountId, input.noticeDate, input.reason, input.recoveryOfficerId ?? null,
          input.vehicleLocation ?? null, input.remarks ?? null, snap.o, snap.oa, snap.oc, req.user!.id]);
      const id = ins.rows[0]!.id;
      await client.query("INSERT INTO recovery_events (case_id, from_status, to_status, event_date, note, by_user) VALUES ($1,NULL,'notice_issued',$2,$3,$4)", [id, input.noticeDate, input.reason, req.user!.id]);
      const detail = (await loadDetail(client, id, branchId))!;
      await audit({ userId: req.user!.id, branchId, action: "create", entity: "recovery_case", entityId: id, after: { ...detail, events: undefined }, ip: clientIp(req) }, client);
      return detail;
    });
    res.status(201).json({ id: d.id, caseNo: d.caseNo });
  } catch (e) {
    const err = e as { code?: string; constraint?: string };
    if (err?.code === "23505" && err.constraint === "recovery_open_account_idx") throw new HttpError(409, "This account already has an open recovery case", { field: "accountId" });
    throw e;
  }
}));

recoveryRouter.put("/cases/:id", requirePermission("finance:edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const input = recoveryUpdateSchema.parse(req.body);
  const branchId = requireBranch(req);
  await withTransaction(async (client) => {
    const before = await loadCase(client, id, branchId, true);
    if (!before) throw new HttpError(404, "Not found");
    if (before.status === "released" || before.status === "settled") throw new HttpError(409, "A closed case cannot be edited");
    await assertOfficer(client, input.recoveryOfficerId, branchId);
    await client.query("UPDATE recovery_cases SET reason=$1, recovery_officer_id=$2, vehicle_location=$3, remarks=$4, updated_at=now() WHERE id=$5",
      [input.reason, input.recoveryOfficerId ?? null, input.vehicleLocation ?? null, input.remarks ?? null, id]);
    const after = (await loadCase(client, id, branchId))!;
    await audit({ userId: req.user!.id, branchId, action: "update", entity: "recovery_case", entityId: id, before: { reason: before.reason, officer: before.recovery_officer_id, location: before.vehicle_location, remarks: before.remarks },
      after: { reason: after.reason, officer: after.recovery_officer_id, location: after.vehicle_location, remarks: after.remarks }, ip: clientIp(req) }, client);
  });
  res.status(204).end();
}));

recoveryRouter.post("/cases/:id/status", requirePermission("finance:edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const input = recoveryStatusSchema.parse(req.body);
  const branchId = requireBranch(req);
  await withTransaction(async (client) => {
    const row = await loadCase(client, id, branchId, true);
    if (!row) throw new HttpError(404, "Not found");
    const from = row.status;
    const to = input.to as RecoveryStatus;
    if (!RECOVERY_TRANSITIONS[from].includes(to)) throw new HttpError(409, `A case that is ${from.replace("_", " ")} cannot become ${to.replace("_", " ")}`);

    const t = (await client.query<{ today: string; last: string | null }>(
      `SELECT ${TODAY}::text AS today, (SELECT max(event_date)::text FROM recovery_events WHERE case_id = $1) AS last`, [id])).rows[0]!;
    const date = input.date ?? t.today;
    if (date > t.today) throw new HttpError(400, "Date cannot be in the future", { field: "date" });
    if (date < (t.last ?? row.notice_date)) throw new HttpError(400, "Date cannot be before the previous step of this case", { field: "date" });
    const amount = to === "auctioned" || to === "settled" ? parseRecoveryAmount(to, input.amount) : null;

    const sets: Record<string, unknown> = { status: to };
    if (to === "seized") Object.assign(sets, { seized_date: date, vehicle_location: input.location });
    if (to === "in_yard") Object.assign(sets, { yard_name: input.yardName, yard_in_date: date, vehicle_location: input.yardName });
    if (to === "released") sets.released_date = date;
    if (to === "auctioned") Object.assign(sets, { auction_date: date, auction_amount: amount });
    if (to === "settled") Object.assign(sets, { settled_date: date, settlement_amount: amount });
    const keys = Object.keys(sets);
    await client.query(`UPDATE recovery_cases SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(", ")}, updated_at = now() WHERE id = $${keys.length + 1}`, [...keys.map((k) => sets[k]), id]);
    await client.query(
      "INSERT INTO recovery_events (case_id, from_status, to_status, event_date, note, location, amount, by_user) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [id, from, to, date, input.note ?? null, input.location ?? input.yardName ?? null, amount, req.user!.id]);

    if (to === "seized") await moveAccount(client, row.account_id, "seized", `Recovery case ${row.case_no}: vehicle seized`, req.user!.id);
    if (to === "released" && (from === "seized" || from === "in_yard")) await moveAccount(client, row.account_id, "active", `Recovery case ${row.case_no}: vehicle released`, req.user!.id);

    await audit({ userId: req.user!.id, branchId, action: "status_change", entity: "recovery_case", entityId: id, before: { status: from }, after: { status: to, date, note: input.note ?? null, amount }, ip: clientIp(req) }, client);
  });
  res.status(204).end();
}));
