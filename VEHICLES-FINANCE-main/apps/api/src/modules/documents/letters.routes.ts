import { Router, type Request } from "express";
import type pg from "pg";
import { z } from "zod";
import { LETTER_TYPES, LETTER_TYPE_VALUES, issueLetterSchema, type LetterRow, type LetterSnapshot, type LetterType } from "@vfe/shared";
import { db, withTransaction } from "../../db/pool.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent, requirePermission, resolveBranch } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";
import { loadCompany } from "../settings/settings.routes.js";
import { LETTER_TITLES, renderLetter } from "./letterPdf.js";

const TODAY = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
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

interface AccountFacts {
  id: string; account_no: string; status: string; finance_date: string; finance_amount: string; emi: string; frequency: string; closed_date: string | null;
  customer_name: string; relation_name: string | null; address: string; mobile: string; vehicle_label: string; registration_no: string | null;
  engine_no: string; chassis_no: string; branch_name: string; outstanding: string; od_amount: string; od_count: string; today: string;
  case_id: string | null; case_no: string | null; notice_date: string | null;
}

async function loadFacts(client: pg.Pool | pg.PoolClient, accountId: string, branchId: string): Promise<AccountFacts | undefined> {
  return (await client.query<AccountFacts>(
    `SELECT f.id, f.account_no, f.status, f.finance_date::text AS finance_date, f.finance_amount, f.emi, f.frequency, (f.closed_at AT TIME ZONE 'Asia/Kolkata')::date::text AS closed_date,
            c.party_name AS customer_name, c.relation_name,
            concat_ws(', ', NULLIF(c.door_no, ''), NULLIF(c.street, ''), c.village_town, NULLIF(c.mandal, ''), c.district, c.state) || ' - ' || c.pin_code AS address, c.mobile,
            v.manufacturer || ' ' || v.model AS vehicle_label, v.registration_no, v.engine_no, v.chassis_no, b.name AS branch_name,
            s.outstanding, s.od_amount, s.od_count, ${TODAY}::text AS today, rc.id AS case_id, rc.case_no, rc.notice_date::text AS notice_date
       FROM finance_accounts f
       JOIN customers c ON c.id = f.customer_id JOIN vehicles v ON v.id = f.vehicle_id JOIN branches b ON b.id = f.branch_id
       LEFT JOIN LATERAL (
         SELECT COALESCE(sum(i.amount - i.paid_amount), 0) AS outstanding,
                count(*) FILTER (WHERE i.paid_amount < i.amount AND i.due_date < ${TODAY}) AS od_count,
                COALESCE(sum(i.amount - i.paid_amount) FILTER (WHERE i.due_date < ${TODAY}), 0) AS od_amount
           FROM finance_installments i WHERE i.account_id = f.id) s ON true
       LEFT JOIN LATERAL (
         SELECT r.id, r.case_no, r.notice_date FROM recovery_cases r
          WHERE r.account_id = f.id AND r.status IN ('notice_issued','recovery_pending') ORDER BY r.created_at DESC LIMIT 1) rc ON true
      WHERE f.id = $1 AND f.branch_id = $2`, [accountId, branchId])).rows[0];
}

/** Why a letter cannot be issued, or null when it can. The same rule drives the screen and the server. */
function refusal(type: LetterType, f: AccountFacts): string | null {
  if (type === "demand_notice") {
    if (!["active", "defaulted"].includes(f.status)) return "The account is not running";
    return Number(f.od_count) > 0 ? null : "No installment is overdue";
  }
  if (type === "repossession_notice") return f.case_id ? null : "The account has no open recovery case at the notice stage";
  if (f.status !== "closed") return "The account is not closed";
  return Number(f.outstanding) === 0 ? null : "An amount is still outstanding";
}

async function buildSnapshot(client: pg.Pool | pg.PoolClient, f: AccountFacts, signatory: string): Promise<LetterSnapshot> {
  const company = await loadCompany();
  const od = (await client.query<{ seq: number; due_date: string; pending: string }>(
    `SELECT seq, due_date::text AS due_date, amount - paid_amount AS pending FROM finance_installments
      WHERE account_id = $1 AND paid_amount < amount AND due_date < ${TODAY} ORDER BY seq LIMIT 24`, [f.id])).rows;
  return {
    company: { name: company.companyName, address: company.address, phone: company.phone, email: company.email },
    branchName: f.branch_name,
    customer: { name: f.customer_name, relationName: f.relation_name, address: f.address, mobile: f.mobile },
    account: { accountNo: f.account_no, financeDate: f.finance_date, financeAmount: Number(f.finance_amount), emi: Number(f.emi), frequency: f.frequency },
    vehicle: { label: f.vehicle_label, registrationNo: f.registration_no, engineNo: f.engine_no, chassisNo: f.chassis_no },
    outstanding: Number(f.outstanding), overdueAmount: Number(f.od_amount), overdueCount: Number(f.od_count),
    overdue: od.map((o) => ({ seq: o.seq, dueDate: o.due_date, pending: Number(o.pending) })),
    caseNo: f.case_no, noticeDate: f.notice_date, closedDate: f.closed_date, signatory,
  };
}

interface LRow { id: string; letter_no: string; letter_type: LetterType; letter_date: string; account_id: string; account_no: string; customer_name: string; case_no: string | null; issuer: string | null; issued_at: Date }
const L_FROM = `FROM letters l JOIN finance_accounts f ON f.id = l.account_id JOIN customers c ON c.id = f.customer_id
  LEFT JOIN recovery_cases r ON r.id = l.case_id LEFT JOIN users u ON u.id = l.issued_by`;
const L_COLS = `l.id, l.letter_no, l.letter_type, l.letter_date::text AS letter_date, l.account_id, f.account_no, c.party_name AS customer_name, r.case_no, u.full_name AS issuer, l.issued_at`;
const toRow = (r: LRow): LetterRow => ({ id: r.id, letterNo: r.letter_no, letterType: r.letter_type, letterDate: r.letter_date, accountId: r.account_id, accountNo: r.account_no, customerName: r.customer_name, caseNo: r.case_no, issuedByName: r.issuer, issuedAt: r.issued_at.toISOString() });

const listQuery = z.object({
  accountId: z.string().uuid().optional(),
  letterType: z.enum(LETTER_TYPE_VALUES).optional(),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export const lettersRouter = Router();
lettersRouter.use(authenticate, requirePasswordCurrent, resolveBranch);

lettersRouter.get("/", requirePermission("finance:view"), asyncHandler(async (req, res) => {
  const q = listQuery.parse(req.query);
  const params: unknown[] = [requireBranch(req)];
  const where = ["l.branch_id = $1"];
  if (q.accountId) { params.push(q.accountId); where.push(`l.account_id = $${params.length}`); }
  if (q.letterType) { params.push(q.letterType); where.push(`l.letter_type = $${params.length}`); }
  if (q.search) { params.push(`%${escapeLike(q.search)}%`); const t = `$${params.length}`; where.push(`(l.letter_no ILIKE ${t} OR f.account_no ILIKE ${t} OR c.party_name ILIKE ${t})`); }
  const w = `WHERE ${where.join(" AND ")}`;
  const total = Number((await db().query<{ n: string }>(`SELECT count(*) AS n ${L_FROM} ${w}`, params)).rows[0]!.n);
  const rows = (await db().query<LRow>(`SELECT ${L_COLS} ${L_FROM} ${w} ORDER BY l.issued_at DESC, l.id LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`, params)).rows;
  res.json({ rows: rows.map(toRow), total, page: q.page, pageSize: q.pageSize });
}));

lettersRouter.get("/options", requirePermission("finance:view"), asyncHandler(async (req, res) => {
  const accountId = z.string().uuid().parse(req.query.accountId);
  const f = await loadFacts(db(), accountId, requireBranch(req));
  if (!f) throw new HttpError(404, "Finance account not found in this branch");
  res.json({ options: LETTER_TYPES.map((t) => ({ value: t.value, label: t.label, help: t.help, reason: refusal(t.value, f) })) });
}));

lettersRouter.post("/", requirePermission("finance:create"), asyncHandler(async (req, res) => {
  const input = issueLetterSchema.parse(req.body);
  const branchId = requireBranch(req);
  const row = await withTransaction(async (client) => {
    await client.query("SELECT 1 FROM finance_accounts WHERE id = $1 AND branch_id = $2 FOR SHARE", [input.accountId, branchId]);
    const f = await loadFacts(client, input.accountId, branchId);
    if (!f) throw new HttpError(404, "Finance account not found in this branch");
    const why = refusal(input.letterType, f);
    if (why) throw new HttpError(409, `${LETTER_TITLES[input.letterType]} cannot be issued: ${why}`);
    const snapshot = await buildSnapshot(client, f, req.user!.fullName);
    const no = (await client.query<{ n: string }>("SELECT nextval('letter_no_seq') AS n")).rows[0]!.n;
    const letterNo = `LTR-${String(no).padStart(6, "0")}`;
    const ins = await client.query<{ id: string }>(
      `INSERT INTO letters (letter_no, branch_id, account_id, case_id, letter_type, letter_date, snapshot, issued_by)
       VALUES ($1,$2,$3,$4,$5,${TODAY},$6,$7) RETURNING id`,
      [letterNo, branchId, f.id, input.letterType === "repossession_notice" ? f.case_id : null, input.letterType, JSON.stringify(snapshot), req.user!.id]);
    const id = ins.rows[0]!.id;
    await audit({ userId: req.user!.id, branchId, action: "letter_issued", entity: "letter", entityId: id, after: { letterNo, letterType: input.letterType, accountNo: f.account_no, caseNo: f.case_no }, ip: clientIp(req) }, client);
    return (await client.query<LRow>(`SELECT ${L_COLS} ${L_FROM} WHERE l.id = $1`, [id])).rows[0]!;
  });
  res.status(201).json({ letter: toRow(row) });
}));

lettersRouter.get("/:id/pdf", requirePermission("finance:view"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const r = (await db().query<{ letter_no: string; letter_type: LetterType; letter_date: string; snapshot: LetterSnapshot }>(
    "SELECT letter_no, letter_type, letter_date::text AS letter_date, snapshot FROM letters WHERE id = $1 AND branch_id = $2", [id, requireBranch(req)])).rows[0];
  if (!r) throw new HttpError(404, "Not found");
  const pdf = await renderLetter(r.letter_type, r.letter_no, r.letter_date, r.snapshot);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Length", String(pdf.length));
  res.setHeader("Content-Disposition", `attachment; filename="${r.letter_no}.pdf"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(pdf);
}));
