import { Router, type Request, type RequestHandler } from "express";
import rateLimit from "express-rate-limit";
import type pg from "pg";
import { z } from "zod";
import {
  FINANCE_TRANSITIONS,
  FREQUENCIES,
  KYC_REVEAL_ROLES,
  TRANSITION_NEEDS_REASON,
  financeMetaSchema,
  financeTermsSchema,
  installmentState,
  maskGeneric,
  normalizeVehicleId,
  paiseToDecimal,
  scheduleForTerms,
  statusChangeSchema,
  type FinanceDetail,
  type FinanceListRow,
  type FinanceMeta,
  type FinanceOfficer,
  type FinanceSummary,
  type FinanceTerms,
  type FinanceStatus,
  type StoredFinanceStatus,
} from "@vfe/shared";
import { db, withTransaction } from "../../db/pool.js";
import { sendCsv } from "../../http/csv.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent, requirePermission, resolveBranch } from "../../http/middleware.js";
import { postDisbursementVoucher } from "../accounting/collectionVoucher.js";
import { audit } from "../../security/audit.js";
import { decryptField, encryptField, last4 } from "../../security/crypto.js";

const EXPORT_LIMIT = 10_000;
const TODAY = "(now() AT TIME ZONE 'Asia/Kolkata')::date";

// pg returns bigint as string; amounts here stay far below 2^53 paise.
const n = (v: string | number | null): number => Number(v ?? 0);

const FROM = `FROM finance_accounts f
  JOIN customers c ON c.id = f.customer_id
  JOIN vehicles v ON v.id = f.vehicle_id
  LEFT JOIN LATERAL (
    SELECT COALESCE(sum(i.paid_amount), 0) AS paid,
           count(*) FILTER (WHERE i.paid_amount < i.amount AND i.due_date < ${TODAY}) AS od_count,
           COALESCE(sum(i.amount - i.paid_amount) FILTER (WHERE i.due_date < ${TODAY}), 0) AS od_amount,
           min(i.due_date) FILTER (WHERE i.paid_amount < i.amount) AS next_due
      FROM finance_installments i WHERE i.account_id = f.id) s ON true`;
const DERIVED = `(CASE WHEN f.status = 'active' AND s.od_count > 0 THEN 'overdue' ELSE f.status END)`;
const COLS = `f.id, f.account_no, f.customer_id, c.customer_no, c.party_name AS customer_name, f.vehicle_id, v.vehicle_no,
  v.manufacturer || ' ' || v.model AS vehicle_label, v.registration_no, f.finance_date::text AS finance_date, f.finance_amount, f.emi,
  f.installment_count, f.total_payable, s.paid, s.od_count, s.od_amount, s.next_due::text AS next_due, f.status AS stored_status,
  ${DERIVED} AS status, f.branch_id, f.initial_payment, f.down_payment, f.doc_charges, f.rto_charges, f.hp_charges, f.charges_financed,
  f.interest_rate_milli, f.interest_method, f.frequency, f.first_installment_date::text AS first_date, f.last_installment_date::text AS last_date,
  f.total_interest, f.payment_mode, f.bank_name, f.bank_ifsc, f.bank_account_last4, f.remarks, f.finance_officer_id, fo.full_name AS officer_name,
  f.created_at, f.activated_at, f.closed_at`;
const FROM_FULL = `${FROM} LEFT JOIN users fo ON fo.id = f.finance_officer_id`;

interface Row {
  id: string; account_no: string; customer_id: string; customer_no: string; customer_name: string; vehicle_id: string; vehicle_no: string;
  vehicle_label: string; registration_no: string | null; finance_date: string; finance_amount: string; emi: string; installment_count: number;
  total_payable: string; paid: string; od_count: string; od_amount: string; next_due: string | null; stored_status: StoredFinanceStatus; status: FinanceStatus;
  branch_id: string; initial_payment: string; down_payment: string; doc_charges: string; rto_charges: string; hp_charges: string; charges_financed: boolean;
  interest_rate_milli: number; interest_method: string; frequency: FinanceDetail["frequency"]; first_date: string; last_date: string; total_interest: string;
  payment_mode: FinanceDetail["paymentMode"]; bank_name: string | null; bank_ifsc: string | null; bank_account_last4: string | null; remarks: string | null;
  finance_officer_id: string | null; officer_name: string | null; created_at: Date; activated_at: Date | null; closed_at: Date | null;
}

const toListRow = (r: Row): FinanceListRow => ({
  id: r.id, accountNo: r.account_no, customerId: r.customer_id, customerNo: r.customer_no, customerName: r.customer_name,
  vehicleId: r.vehicle_id, vehicleNo: r.vehicle_no, vehicleLabel: r.vehicle_label, registrationNo: r.registration_no,
  financeDate: r.finance_date, financeAmount: n(r.finance_amount), emi: n(r.emi), installmentCount: r.installment_count,
  totalPayable: n(r.total_payable), paidAmount: n(r.paid), outstanding: n(r.total_payable) - n(r.paid),
  overdueAmount: n(r.od_amount), overdueCount: n(r.od_count), nextDueDate: r.next_due, status: r.status, storedStatus: r.stored_status,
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

async function loadRow(client: pg.Pool | pg.PoolClient, id: string, branchId: string, lock = false): Promise<Row | undefined> {
  // FOR UPDATE cannot be applied across the lateral aggregate, so lock the account row separately.
  if (lock) await client.query("SELECT 1 FROM finance_accounts WHERE id = $1 AND branch_id = $2 FOR UPDATE", [id, branchId]);
  const { rows } = await client.query<Row>(`SELECT ${COLS} ${FROM_FULL} WHERE f.id = $1 AND f.branch_id = $2`, [id, branchId]);
  return rows[0];
}

async function loadDetail(client: pg.Pool | pg.PoolClient, id: string, branchId: string): Promise<FinanceDetail | undefined> {
  const r = await loadRow(client, id, branchId);
  if (!r) return undefined;
  // One connection runs one query at a time, so these are awaited in turn.
  const inst = await client.query<{ id: string; seq: number; due_date: string; principal: string; interest: string; amount: string; paid_amount: string }>(
      "SELECT id, seq, due_date::text AS due_date, principal, interest, amount, paid_amount FROM finance_installments WHERE account_id = $1 ORDER BY seq", [id]);
  const hist = await client.query<{ id: string; from_status: string | null; to_status: string; reason: string | null; name: string | null; changed_at: Date }>(
      `SELECT h.id, h.from_status, h.to_status, h.reason, u.full_name AS name, h.changed_at FROM finance_status_history h
         LEFT JOIN users u ON u.id = h.changed_by WHERE h.account_id = $1 ORDER BY h.changed_at, h.id`, [id]);
  const today = await client.query<{ d: string }>(`SELECT ${TODAY}::text AS d`);
  const t = today.rows[0]!.d;
  const charges = n(r.doc_charges) + n(r.rto_charges) + n(r.hp_charges);
  return {
    ...toListRow(r),
    branchId: r.branch_id, initialPayment: n(r.initial_payment), downPayment: n(r.down_payment), docCharges: n(r.doc_charges),
    rtoCharges: n(r.rto_charges), hpCharges: n(r.hp_charges), chargesFinanced: r.charges_financed,
    principal: n(r.finance_amount) + (r.charges_financed ? charges : 0),
    interestRateMilli: r.interest_rate_milli, interestMethod: r.interest_method, frequency: r.frequency,
    firstInstallmentDate: r.first_date, lastInstallmentDate: r.last_date, totalInterest: n(r.total_interest), paymentMode: r.payment_mode,
    bankName: r.bank_name, bankIfsc: r.bank_ifsc, bankAccountMasked: maskGeneric(r.bank_account_last4), remarks: r.remarks,
    financeOfficerId: r.finance_officer_id, financeOfficerName: r.officer_name, createdAt: r.created_at.toISOString(),
    activatedAt: r.activated_at?.toISOString() ?? null, closedAt: r.closed_at?.toISOString() ?? null,
    installments: inst.rows.map((i) => {
      const row = { amount: n(i.amount), paidAmount: n(i.paid_amount), dueDate: i.due_date };
      return { id: i.id, seq: i.seq, dueDate: i.due_date, principal: n(i.principal), interest: n(i.interest), amount: row.amount, paidAmount: row.paidAmount, state: installmentState(row, t) };
    }),
    history: hist.rows.map((h) => ({ id: h.id, fromStatus: h.from_status, toStatus: h.to_status, reason: h.reason, changedByName: h.name, changedAt: h.changed_at.toISOString() })),
    allowedTransitions: [...FINANCE_TRANSITIONS[r.stored_status]],
  };
}

/** Audit snapshots carry the masked account number only. */
const snapshot = (d: FinanceDetail) => ({ ...d, installments: undefined, history: undefined, installmentRows: d.installments.length });

const DUPLICATES: Record<string, { field: string; message: string }> = {
  finance_accounts_open_vehicle_idx: { field: "vehicleId", message: "This vehicle already has an open finance account" },
};
function rethrow(err: unknown): never {
  const e = err as { code?: string; constraint?: string };
  const hit = e?.code === "23505" ? DUPLICATES[e.constraint ?? ""] : undefined;
  if (hit) throw new HttpError(409, hit.message, { field: hit.field });
  throw err;
}

async function assertOfficer(client: pg.PoolClient, officerId: string | undefined, branchId: string): Promise<void> {
  if (!officerId) return;
  const r = await client.query(
    `SELECT 1 FROM users u JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = $2
      WHERE u.id = $1 AND u.is_active AND u.role IN ('finance_officer','branch_manager')`, [officerId, branchId]);
  if (!r.rows[0]) throw new HttpError(400, "Finance officer not found in this branch", { field: "financeOfficerId" });
}

/** Validates the links and writes the terms and a freshly generated schedule. The client's numbers are never trusted. */
async function writeTerms(client: pg.PoolClient, t: FinanceTerms, branchId: string, existingId: string | null, userId: string, keepBank: { enc: string | null; last4: string | null } | null): Promise<string> {
  const method = await client.query<{ is_active: boolean }>("SELECT is_active FROM interest_methods WHERE code = $1", [t.interestMethod]);
  if (!method.rows[0]?.is_active) throw new HttpError(400, "This interest method is not available", { field: "interestMethod" });

  const cust = await client.query<{ status: string }>("SELECT status FROM customers WHERE id = $1 AND branch_id = $2", [t.customerId, branchId]);
  if (!cust.rows[0]) throw new HttpError(400, "Customer not found in this branch", { field: "customerId" });
  if (cust.rows[0].status !== "active") throw new HttpError(400, "This customer is inactive", { field: "customerId" });

  const veh = await client.query<{ status: string; customer_id: string | null }>(
    "SELECT status, customer_id FROM vehicles WHERE id = $1 AND branch_id = $2 FOR UPDATE", [t.vehicleId, branchId]);
  const v = veh.rows[0];
  if (!v) throw new HttpError(400, "Vehicle not found in this branch", { field: "vehicleId" });
  if (v.status !== "active") throw new HttpError(400, "This vehicle is inactive", { field: "vehicleId" });
  if (v.customer_id && v.customer_id !== t.customerId) throw new HttpError(400, "This vehicle is registered to a different customer", { field: "vehicleId" });
  await assertOfficer(client, t.financeOfficerId, branchId);

  const s = scheduleForTerms(t);
  const last = s.rows[s.rows.length - 1]!.dueDate;
  const bankEnc = t.bankAccountNo ? encryptField(t.bankAccountNo) : keepBank?.enc ?? null;
  const bankLast4 = t.bankAccountNo ? last4(t.bankAccountNo) : keepBank?.last4 ?? null;
  const cols: [string, unknown][] = [
    ["customer_id", t.customerId], ["vehicle_id", t.vehicleId], ["finance_date", t.financeDate], ["initial_payment", t.initialPayment],
    ["down_payment", t.downPayment], ["finance_amount", t.financeAmount], ["doc_charges", t.docCharges], ["rto_charges", t.rtoCharges],
    ["hp_charges", t.hpCharges], ["charges_financed", t.chargesFinanced], ["interest_rate_milli", t.interestRate], ["interest_method", t.interestMethod],
    ["frequency", t.frequency], ["installment_count", t.installments], ["emi", s.emi], ["first_installment_date", t.firstInstallmentDate],
    ["last_installment_date", last], ["total_interest", s.totalInterest], ["total_payable", s.totalPayable], ["payment_mode", t.paymentMode],
    ["bank_name", t.bankName ?? null], ["bank_ifsc", t.ifsc ?? null], ["bank_account_enc", bankEnc], ["bank_account_last4", bankLast4],
    ["remarks", t.remarks ?? null], ["finance_officer_id", t.financeOfficerId ?? null],
  ];

  let id = existingId;
  if (id) {
    await client.query("DELETE FROM finance_installments WHERE account_id = $1", [id]);
    await client.query(`UPDATE finance_accounts SET ${cols.map(([c], i) => `${c} = $${i + 1}`).join(", ")}, updated_at = now() WHERE id = $${cols.length + 1}`, [...cols.map((c) => c[1]), id]);
  } else {
    const seq = await client.query<{ n: string }>("SELECT nextval('finance_account_no_seq') AS n");
    const all: [string, unknown][] = [["branch_id", branchId], ["account_no", `FA${seq.rows[0]!.n.padStart(6, "0")}`], ["created_by", userId], ...cols];
    const ins = await client.query<{ id: string }>(
      `INSERT INTO finance_accounts (${all.map((c) => c[0]).join(", ")}) VALUES (${all.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, all.map((c) => c[1]));
    id = ins.rows[0]!.id;
  }
  await client.query(
    `INSERT INTO finance_installments (account_id, seq, due_date, principal, interest, amount)
     SELECT $1, * FROM unnest($2::int[], $3::date[], $4::bigint[], $5::bigint[], $6::bigint[])`,
    [id, s.rows.map((r) => r.seq), s.rows.map((r) => r.dueDate), s.rows.map((r) => r.principal), s.rows.map((r) => r.interest), s.rows.map((r) => r.amount)],
  );
  if (!v.customer_id) await client.query("UPDATE vehicles SET customer_id = $1, updated_at = now() WHERE id = $2", [t.customerId, t.vehicleId]);
  return id;
}

const SORTS: Record<string, string> = {
  accountNo: "f.account_no", customerName: "lower(c.party_name)", vehicleNo: "v.vehicle_no", financeDate: "f.finance_date",
  financeAmount: "f.finance_amount", emi: "f.emi", status: DERIVED, nextDueDate: "s.next_due", createdAt: "f.created_at",
};

const listQuery = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(["pending", "active", "overdue", "closed", "defaulted", "seized"]).optional(),
  customerId: z.string().uuid().optional(),
  vehicleId: z.string().uuid().optional(),
  /** Accounts a recovery case can be opened against: active, defaulted or seized, with no open case. */
  recoverable: z.enum(["true"]).optional(),
  receivable: z.enum(["true"]).optional(),
  sort: z.string().max(40).optional(),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

function buildList(req: Request) {
  const q = listQuery.parse(req.query);
  const params: unknown[] = [requireBranch(req)];
  const where = ["f.branch_id = $1"];
  if (q.search) {
    params.push(`%${escapeLike(q.search)}%`);
    const t = `$${params.length}`;
    const parts = [`f.account_no ILIKE ${t}`, `c.party_name ILIKE ${t}`, `c.customer_no ILIKE ${t}`, `v.vehicle_no ILIKE ${t}`];
    const compact = normalizeVehicleId(q.search);
    if (compact) {
      params.push(`%${escapeLike(compact)}%`);
      parts.push(`v.registration_no ILIKE $${params.length}`);
    }
    where.push(`(${parts.join(" OR ")})`);
  }
  if (q.status) { params.push(q.status); where.push(`${DERIVED} = $${params.length}`); }
  if (q.customerId) { params.push(q.customerId); where.push(`f.customer_id = $${params.length}`); }
  if (q.vehicleId) { params.push(q.vehicleId); where.push(`f.vehicle_id = $${params.length}`); }
  if (q.receivable) where.push("f.status IN ('active','defaulted','seized')");
  if (q.recoverable) where.push(`f.status IN ('active','defaulted','seized') AND NOT EXISTS (SELECT 1 FROM recovery_cases rc WHERE rc.account_id = f.id AND rc.status NOT IN ('released','settled'))`);
  const known = q.sort && SORTS[q.sort];
  const orderBy = `${known || "f.created_at"} ${known ? (q.dir === "desc" ? "DESC" : "ASC") : "DESC"} NULLS LAST, f.id`;
  return { q, params, where: `WHERE ${where.join(" AND ")}`, orderBy };
}

const revealLimiter = rateLimit({
  windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? "anonymous", message: { error: "Too many reveals. Please wait a minute." },
});
const requireReveal: RequestHandler = (req, _res, next) => {
  if (!KYC_REVEAL_ROLES.has(req.user!.role)) throw new HttpError(403, "You are not allowed to view full bank account numbers");
  next();
};

export const financeRouter = Router();
financeRouter.use(authenticate, requirePasswordCurrent, resolveBranch);

financeRouter.get("/methods", requirePermission("finance:view"), asyncHandler(async (_req, res) => {
  const { rows } = await db().query<{ code: string; name: string; description: string }>("SELECT code, name, description FROM interest_methods WHERE is_active ORDER BY name");
  res.json({ methods: rows, frequencies: FREQUENCIES.map(({ value, label }) => ({ value, label })) });
}));

financeRouter.get("/officers", requirePermission("finance:view"), asyncHandler(async (req, res) => {
  const { rows } = await db().query<{ id: string; full_name: string; role: string }>(
    `SELECT u.id, u.full_name, u.role FROM users u JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = $1
      WHERE u.is_active AND u.role IN ('finance_officer','branch_manager') ORDER BY u.full_name`, [requireBranch(req)]);
  const officers: FinanceOfficer[] = rows.map((r) => ({ id: r.id, fullName: r.full_name, role: r.role }));
  res.json({ officers });
}));

financeRouter.get("/accounts/summary", requirePermission("finance:view"), asyncHandler(async (req, res) => {
  const { rows } = await db().query<{ status: string; cnt: string; outstanding: string; od: string }>(
    `SELECT ${DERIVED} AS status, count(*) AS cnt,
            COALESCE(sum(f.total_payable - s.paid) FILTER (WHERE f.status <> 'closed'), 0) AS outstanding,
            COALESCE(sum(s.od_amount), 0) AS od
       ${FROM} WHERE f.branch_id = $1 GROUP BY 1`, [requireBranch(req)]);
  const out: FinanceSummary = { pending: 0, active: 0, overdue: 0, defaulted: 0, seized: 0, closed: 0, outstanding: 0, overdueAmount: 0 };
  for (const r of rows) {
    out[r.status as keyof Pick<FinanceSummary, "pending" | "active" | "overdue" | "defaulted" | "seized" | "closed">] = Number(r.cnt);
    out.outstanding += n(r.outstanding);
    if (r.status === "overdue" || r.status === "active") out.overdueAmount += n(r.od);
  }
  res.json(out);
}));

financeRouter.get("/accounts", requirePermission("finance:view"), asyncHandler(async (req, res) => {
  const { q, params, where, orderBy } = buildList(req);
  const [rows, count] = await Promise.all([
    db().query<Row>(`SELECT ${COLS} ${FROM_FULL} ${where} ORDER BY ${orderBy} LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`, params),
    db().query<{ n: string }>(`SELECT count(*) AS n ${FROM} ${where}`, params),
  ]);
  res.json({ rows: rows.rows.map(toListRow), total: Number(count.rows[0]!.n), page: q.page, pageSize: q.pageSize });
}));

financeRouter.get("/accounts/export", requirePermission("finance:export"), asyncHandler(async (req, res) => {
  const { params, where, orderBy } = buildList(req);
  const { rows } = await db().query<Row>(`SELECT ${COLS} ${FROM_FULL} ${where} ORDER BY ${orderBy} LIMIT ${EXPORT_LIMIT}`, params);
  await audit({ userId: req.user!.id, branchId: req.branchId ?? null, action: "export", entity: "finance_accounts", after: { rows: rows.length }, ip: clientIp(req) });
  sendCsv(res, "finance-accounts.csv",
    ["Account No", "Customer No", "Customer", "Vehicle No", "Registration No", "Finance Date", "Finance Amount", "Installments", "EMI", "Total Payable", "Received", "Outstanding", "Overdue Amount", "Next Due", "Status"],
    rows.map((r) => [r.account_no, r.customer_no, r.customer_name, r.vehicle_no, r.registration_no, r.finance_date, paiseToDecimal(n(r.finance_amount)), r.installment_count,
      paiseToDecimal(n(r.emi)), paiseToDecimal(n(r.total_payable)), paiseToDecimal(n(r.paid)), paiseToDecimal(n(r.total_payable) - n(r.paid)), paiseToDecimal(n(r.od_amount)), r.next_due, r.status]));
}));

financeRouter.get("/accounts/:id", requirePermission("finance:view"), asyncHandler(async (req, res) => {
  const d = await loadDetail(db(), parseId(req.params.id), requireBranch(req));
  if (!d) throw new HttpError(404, "Not found");
  res.json({ account: d });
}));

financeRouter.post("/accounts", requirePermission("finance:create"), asyncHandler(async (req, res) => {
  const t = financeTermsSchema.parse(req.body);
  const branchId = requireBranch(req);
  try {
    const out = await withTransaction(async (client) => {
      const id = await writeTerms(client, t, branchId, null, req.user!.id, null);
      const d = (await loadDetail(client, id, branchId))!;
      await audit({ userId: req.user!.id, branchId, action: "create", entity: "finance_account", entityId: id, after: snapshot(d), ip: clientIp(req) }, client);
      return d;
    });
    res.status(201).json({ id: out.id, accountNo: out.accountNo });
  } catch (e) { rethrow(e); }
}));

/** Blank bank account number on edit means "keep what is on file" (the full number is never sent to the browser). */
financeRouter.put("/accounts/:id", requirePermission("finance:edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const branchId = requireBranch(req);
  try {
    await withTransaction(async (client) => {
      const before = await loadDetail(client, id, branchId);
      if (!before) throw new HttpError(404, "Not found");
      await client.query("SELECT 1 FROM finance_accounts WHERE id = $1 FOR UPDATE", [id]);
      const cur = (await client.query<{ status: string; bank_account_enc: string | null; bank_account_last4: string | null }>(
        "SELECT status, bank_account_enc, bank_account_last4 FROM finance_accounts WHERE id = $1", [id])).rows[0]!;
      const keep = { enc: cur.bank_account_enc, last4: cur.bank_account_last4 };
      if (cur.status === "pending") {
        await writeTerms(client, financeTermsSchema.parse(req.body), branchId, id, req.user!.id, keep);
      } else {
        const m: FinanceMeta = financeMetaSchema.parse(req.body);
        await assertOfficer(client, m.financeOfficerId, branchId);
        await client.query(
          `UPDATE finance_accounts SET payment_mode=$1, bank_name=$2, bank_ifsc=$3, bank_account_enc=$4, bank_account_last4=$5, remarks=$6,
                  finance_officer_id=$7, updated_at=now() WHERE id=$8`,
          [m.paymentMode, m.bankName ?? null, m.ifsc ?? null, m.bankAccountNo ? encryptField(m.bankAccountNo) : keep.enc, m.bankAccountNo ? last4(m.bankAccountNo) : keep.last4,
            m.remarks ?? null, m.financeOfficerId ?? null, id]);
      }
      const after = (await loadDetail(client, id, branchId))!;
      await audit({ userId: req.user!.id, branchId, action: "update", entity: "finance_account", entityId: id, before: snapshot(before), after: snapshot(after), ip: clientIp(req) }, client);
    });
    res.status(204).end();
  } catch (e) { rethrow(e); }
}));

financeRouter.post("/accounts/:id/status", requirePermission("finance:edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const branchId = requireBranch(req);
  const { to, reason } = statusChangeSchema.parse(req.body);
  await withTransaction(async (client) => {
    const row = await loadRow(client, id, branchId, true);
    if (!row) throw new HttpError(404, "Not found");
    const from = row.stored_status;
    if (!FINANCE_TRANSITIONS[from].includes(to)) throw new HttpError(409, `An account that is ${from} cannot become ${to}`);
    if (TRANSITION_NEEDS_REASON(from, to) && !reason) throw new HttpError(400, "A reason is required for this change", { field: "reason" });
    if (to === "closed") {
      const open = await client.query<{ c: string }>("SELECT count(*) AS c FROM finance_installments WHERE account_id = $1 AND paid_amount < amount", [id]);
      if (Number(open.rows[0]!.c) > 0) throw new HttpError(409, "Every installment must be paid before the account can be closed");
    }
    await client.query(
      `UPDATE finance_accounts SET status = $1, updated_at = now(),
              activated_at = CASE WHEN $1 = 'active' AND activated_at IS NULL THEN now() ELSE activated_at END,
              closed_at = CASE WHEN $1 = 'closed' THEN now() ELSE closed_at END WHERE id = $2`, [to, id]);
    if (from === "pending" && to === "active") await postDisbursementVoucher(client, id, req.user!.id);
    await client.query("INSERT INTO finance_status_history (account_id, from_status, to_status, reason, changed_by) VALUES ($1,$2,$3,$4,$5)", [id, from, to, reason ?? null, req.user!.id]);
    await audit({ userId: req.user!.id, branchId, action: "status_change", entity: "finance_account", entityId: id, before: { status: from }, after: { status: to, reason: reason ?? null }, ip: clientIp(req) }, client);
  });
  res.status(204).end();
}));

financeRouter.post("/accounts/:id/reveal-bank", requirePermission("finance:view"), requireReveal, revealLimiter, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const branchId = requireBranch(req);
  const { rows } = await db().query<{ enc: string | null }>("SELECT bank_account_enc AS enc FROM finance_accounts WHERE id = $1 AND branch_id = $2", [id, branchId]);
  if (!rows[0]) throw new HttpError(404, "Not found");
  if (!rows[0].enc) throw new HttpError(404, "No value is on file");
  await audit({ userId: req.user!.id, branchId, action: "reveal_bank", entity: "finance_account", entityId: id, after: { field: "bankAccount" }, ip: clientIp(req) });
  res.setHeader("Cache-Control", "no-store");
  res.json({ value: decryptField(rows[0].enc) });
}));

financeRouter.delete("/accounts/:id", requirePermission("finance:delete"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const branchId = requireBranch(req);
  await withTransaction(async (client) => {
    const before = await loadDetail(client, id, branchId);
    if (!before) throw new HttpError(404, "Not found");
    await client.query("SELECT 1 FROM finance_accounts WHERE id = $1 FOR UPDATE", [id]);
    if (before.storedStatus !== "pending") throw new HttpError(409, "Only a pending account can be deleted. Close or reverse an active one instead.");
    await client.query("DELETE FROM finance_installments WHERE account_id = $1", [id]);
    await client.query("DELETE FROM finance_accounts WHERE id = $1", [id]);
    await audit({ userId: req.user!.id, branchId, action: "delete", entity: "finance_account", entityId: id, before: snapshot(before), ip: clientIp(req) }, client);
  });
  res.status(204).end();
}));
