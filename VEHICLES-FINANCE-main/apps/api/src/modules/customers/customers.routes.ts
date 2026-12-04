import { Router, type Request } from "express";
import rateLimit from "express-rate-limit";
import type pg from "pg";
import { z } from "zod";
import {
  KYC_REVEAL_ROLES,
  PAN_RE,
  ageOn,
  customerCreateSchema,
  customerUpdateSchema,
  guarantorSchema,
  maskAadhaar,
  maskGeneric,
  maskPan,
  type CustomerDetail,
  type CustomerInput,
  type GuarantorDetail,
  type GuarantorInput,
} from "@vfe/shared";
import { db, withTransaction } from "../../db/pool.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { sendCsv } from "../../http/csv.js";
import { authenticate, clientIp, requirePasswordCurrent, requirePermission, resolveBranch } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";
import { blindIndex, decryptField, encryptField, last4 } from "../../security/crypto.js";

const MAX_GUARANTORS = 5;
const EXPORT_LIMIT = 10_000;

// ---------------------------------------------------------------- row mapping

/** Column list is a constant. Encrypted columns and blind indexes are never selected for ordinary reads. */
const COLS = `id, customer_no, party_type, party_name, relation_name, dob::text AS dob, occupation, gender,
  door_no, street, village_town, mandal, district, state, pin_code, phone_residential, phone_office, mobile,
  aadhaar_last4, pan_last4, other_kyc_type, other_kyc_last4, status, created_at, updated_at`;

interface CustomerRow {
  id: string;
  customer_no: string;
  party_type: string;
  party_name: string;
  relation_name: string | null;
  dob: string | null;
  occupation: string | null;
  gender: string | null;
  door_no: string | null;
  street: string | null;
  village_town: string;
  mandal: string | null;
  district: string;
  state: string;
  pin_code: string;
  phone_residential: string | null;
  phone_office: string | null;
  mobile: string;
  aadhaar_last4: string | null;
  pan_last4: string | null;
  other_kyc_type: string | null;
  other_kyc_last4: string | null;
  status: "active" | "inactive";
  created_at: Date;
  updated_at: Date;
}

const toDetail = (r: CustomerRow): CustomerDetail => ({
  id: r.id,
  customerNo: r.customer_no,
  partyName: r.party_name,
  partyType: r.party_type,
  mobile: r.mobile,
  villageTown: r.village_town,
  district: r.district,
  status: r.status,
  createdAt: r.created_at.toISOString(),
  relationName: r.relation_name,
  dob: r.dob,
  age: r.dob ? ageOn(r.dob) : null,
  occupation: r.occupation,
  gender: r.gender,
  doorNo: r.door_no,
  street: r.street,
  mandal: r.mandal,
  state: r.state,
  pinCode: r.pin_code,
  phoneResidential: r.phone_residential,
  phoneOffice: r.phone_office,
  aadhaarMasked: maskAadhaar(r.aadhaar_last4),
  panMasked: maskPan(r.pan_last4),
  otherKycType: r.other_kyc_type,
  otherKycMasked: maskGeneric(r.other_kyc_last4),
  updatedAt: r.updated_at.toISOString(),
});

interface GuarantorRow {
  id: string;
  name: string;
  relationship: string | null;
  occupation: string | null;
  address: string | null;
  mobile: string;
  id_type: string | null;
  id_last4: string | null;
}
const G_COLS = "id, name, relationship, occupation, address, mobile, id_type, id_last4";

const maskFor = (type: string | null, l4: string | null): string | null =>
  type === "aadhaar" ? maskAadhaar(l4) : type === "pan" ? maskPan(l4) : maskGeneric(l4);

const toGuarantor = (r: GuarantorRow): GuarantorDetail => ({
  id: r.id,
  name: r.name,
  relationship: r.relationship,
  occupation: r.occupation,
  address: r.address,
  mobile: r.mobile,
  idType: r.id_type,
  idMasked: maskFor(r.id_type, r.id_last4),
});

// ---------------------------------------------------------------- column builders

type Col = [column: string, value: unknown, keepIfNull?: boolean];

const baseCols = (v: CustomerInput): Col[] => [
  ["party_type", v.partyType],
  ["party_name", v.partyName],
  ["relation_name", v.relationName ?? null],
  ["dob", v.dob ?? null],
  ["occupation", v.occupation ?? null],
  ["gender", v.gender ?? null],
  ["door_no", v.doorNo ?? null],
  ["street", v.street ?? null],
  ["village_town", v.villageTown],
  ["mandal", v.mandal ?? null],
  ["district", v.district],
  ["state", v.state],
  ["pin_code", v.pinCode],
  ["phone_residential", v.phoneResidential ?? null],
  ["phone_office", v.phoneOffice ?? null],
  ["mobile", v.mobile],
  ["status", v.status],
];

/** Identity columns. On edit, a missing value means "leave what is on file" (keepIfNull), since the form only shows masked values. */
function kycCols(v: CustomerInput): Col[] {
  return [
    ["aadhaar_enc", v.aadhaar ? encryptField(v.aadhaar) : null, true],
    ["aadhaar_idx", v.aadhaar ? blindIndex("aadhaar", v.aadhaar) : null, true],
    ["aadhaar_last4", v.aadhaar ? last4(v.aadhaar) : null, true],
    ["pan_enc", v.pan ? encryptField(v.pan) : null, true],
    ["pan_idx", v.pan ? blindIndex("pan", v.pan) : null, true],
    ["pan_last4", v.pan ? last4(v.pan) : null, true],
    ["other_kyc_type", v.otherKycNumber ? (v.otherKycType ?? null) : null, true],
    ["other_kyc_enc", v.otherKycNumber ? encryptField(v.otherKycNumber) : null, true],
    ["other_kyc_idx", v.otherKycNumber ? blindIndex(`other:${v.otherKycType}`, v.otherKycNumber) : null, true],
    ["other_kyc_last4", v.otherKycNumber ? last4(v.otherKycNumber) : null, true],
  ];
}

const replacedKyc = (v: CustomerInput): string[] => [v.aadhaar && "aadhaar", v.pan && "pan", v.otherKycNumber && "otherKyc"].filter((x): x is string => Boolean(x));

const DUPLICATE_MESSAGES: Record<string, { field: string; message: string }> = {
  customers_aadhaar_idx: { field: "aadhaar", message: "A customer with this Aadhaar number is already registered" },
  customers_pan_idx: { field: "pan", message: "A customer with this PAN is already registered" },
  customers_other_kyc_idx: { field: "otherKycNumber", message: "A customer with this ID number is already registered" },
};

/** Says that a duplicate exists without saying who or where, so branches cannot probe each other's customers. */
function rethrowDuplicate(err: unknown): never {
  const e = err as { code?: string; constraint?: string };
  const hit = e?.code === "23505" ? DUPLICATE_MESSAGES[e.constraint ?? ""] : undefined;
  if (hit) throw new HttpError(409, hit.message, { field: hit.field });
  throw err;
}

// ---------------------------------------------------------------- helpers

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

async function lockCustomer(client: pg.PoolClient, id: string, branchId: string): Promise<CustomerRow> {
  const { rows } = await client.query<CustomerRow>(`SELECT ${COLS} FROM customers WHERE id = $1 AND branch_id = $2 FOR UPDATE`, [id, branchId]);
  if (!rows[0]) throw new HttpError(404, "Not found");
  return rows[0];
}

// ---------------------------------------------------------------- router

const SORTS: Record<string, string> = {
  customerNo: "customer_no",
  partyName: "lower(party_name)",
  mobile: "mobile",
  villageTown: "lower(village_town)",
  district: "lower(district)",
  status: "status",
  createdAt: "created_at",
};

const listQuery = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(["active", "inactive"]).optional(),
  sort: z.string().max(40).optional(),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

function buildList(req: Request) {
  const q = listQuery.parse(req.query);
  const params: unknown[] = [requireBranch(req)];
  const where = ["branch_id = $1"];

  if (q.search) {
    params.push(`%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const n = params.length;
    let clause = `party_name ILIKE $${n} OR customer_no ILIKE $${n} OR mobile ILIKE $${n} OR village_town ILIKE $${n}`;
    // An exact Aadhaar or PAN lookup goes through the blind index; partial ID searches are deliberately unsupported.
    const compact = q.search.replace(/[\s-]/g, "");
    if (/^\d{12}$/.test(compact)) {
      params.push(blindIndex("aadhaar", compact));
      clause += ` OR aadhaar_idx = $${params.length}`;
    } else if (PAN_RE.test(compact.toUpperCase())) {
      params.push(blindIndex("pan", compact.toUpperCase()));
      clause += ` OR pan_idx = $${params.length}`;
    }
    where.push(`(${clause})`);
  }
  if (q.status) {
    params.push(q.status);
    where.push(`status = $${params.length}`);
  }
  const sortExpr = SORTS[q.sort ?? ""] ?? "created_at";
  const defaultDir = q.sort && SORTS[q.sort] ? q.dir : "desc";
  return { q, params, where: `WHERE ${where.join(" AND ")}`, orderBy: `${sortExpr} ${defaultDir === "desc" ? "DESC" : "ASC"}, id` };
}

const revealLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? "anonymous",
  message: { error: "Too many ID reveals. Please wait a minute." },
});

const revealBody = z.object({ field: z.enum(["aadhaar", "pan", "otherKyc"]) });
const REVEAL_COLUMN = { aadhaar: "aadhaar_enc", pan: "pan_enc", otherKyc: "other_kyc_enc" } as const;

const requireReveal: import("express").RequestHandler = (req, _res, next) => {
  if (!KYC_REVEAL_ROLES.has(req.user!.role)) throw new HttpError(403, "You are not allowed to view full ID numbers");
  next();
};

export const customersRouter = Router();
customersRouter.use(authenticate, requirePasswordCurrent, resolveBranch);

customersRouter.get(
  "/",
  requirePermission("customers:view"),
  asyncHandler(async (req, res) => {
    const { q, params, where, orderBy } = buildList(req);
    const [rows, count] = await Promise.all([
      db().query<CustomerRow>(`SELECT ${COLS} FROM customers ${where} ORDER BY ${orderBy} LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`, params),
      db().query<{ n: string }>(`SELECT count(*) AS n FROM customers ${where}`, params),
    ]);
    res.json({ rows: rows.rows.map(toDetail), total: Number(count.rows[0]!.n), page: q.page, pageSize: q.pageSize });
  }),
);

customersRouter.get(
  "/export",
  requirePermission("customers:export"),
  asyncHandler(async (req, res) => {
    const { params, where, orderBy } = buildList(req);
    const { rows } = await db().query<CustomerRow>(`SELECT ${COLS} FROM customers ${where} ORDER BY ${orderBy} LIMIT ${EXPORT_LIMIT}`, params);
    await audit({ userId: req.user!.id, branchId: req.branchId ?? null, action: "export", entity: "customers", after: { rows: rows.length }, ip: clientIp(req) });
    // Exports carry masked identifiers only, whatever the user's role.
    sendCsv(
      res,
      "customers.csv",
      ["Customer No", "Party Type", "Name", "Father / Husband", "Date of Birth", "Mobile", "Door No", "Street", "Village / Town", "Mandal", "District", "State", "PIN", "Aadhaar", "PAN", "Status"],
      rows.map((r) => {
        const d = toDetail(r);
        return [d.customerNo, d.partyType, d.partyName, d.relationName, d.dob, d.mobile, d.doorNo, d.street, d.villageTown, d.mandal, d.district, d.state, d.pinCode, d.aadhaarMasked, d.panMasked, d.status];
      }),
    );
  }),
);

customersRouter.get(
  "/:id",
  requirePermission("customers:view"),
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    const branchId = requireBranch(req);
    const { rows } = await db().query<CustomerRow>(`SELECT ${COLS} FROM customers WHERE id = $1 AND branch_id = $2`, [id, branchId]);
    if (!rows[0]) throw new HttpError(404, "Not found");
    const g = await db().query<GuarantorRow>(`SELECT ${G_COLS} FROM guarantors WHERE customer_id = $1 ORDER BY created_at`, [id]);
    res.json({ customer: toDetail(rows[0]), guarantors: g.rows.map(toGuarantor), canReveal: KYC_REVEAL_ROLES.has(req.user!.role) });
  }),
);

customersRouter.post(
  "/",
  requirePermission("customers:create"),
  asyncHandler(async (req, res) => {
    const input = customerCreateSchema.parse(req.body);
    const branchId = requireBranch(req);
    try {
      const created = await withTransaction(async (client) => {
        const seq = await client.query<{ n: string }>("SELECT nextval('customer_no_seq') AS n");
        const customerNo = `C${seq.rows[0]!.n.padStart(6, "0")}`;
        const cols: Col[] = [["branch_id", branchId], ["customer_no", customerNo], ["created_by", req.user!.id], ...baseCols(input), ...kycCols(input)];
        const { rows } = await client.query<CustomerRow>(
          `INSERT INTO customers (${cols.map((c) => c[0]).join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING ${COLS}`,
          cols.map((c) => c[1]),
        );
        const row = rows[0]!;
        // The audit snapshot holds masked identifiers only, never the full numbers.
        await audit({ userId: req.user!.id, branchId, action: "create", entity: "customer", entityId: row.id, after: toDetail(row), ip: clientIp(req) }, client);
        return row;
      });
      res.status(201).json({ id: created.id, customerNo: created.customer_no });
    } catch (e) {
      rethrowDuplicate(e);
    }
  }),
);

customersRouter.put(
  "/:id",
  requirePermission("customers:edit"),
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    const input = customerUpdateSchema.parse(req.body);
    const branchId = requireBranch(req);
    try {
      await withTransaction(async (client) => {
        const before = await lockCustomer(client, id, branchId);
        const cols: Col[] = [...baseCols(input), ...kycCols(input)];
        const sets = cols.map(([c, , keep], i) => (keep ? `${c} = COALESCE($${i + 1}, ${c})` : `${c} = $${i + 1}`));
        const { rows } = await client.query<CustomerRow>(
          `UPDATE customers SET ${sets.join(", ")}, updated_at = now() WHERE id = $${cols.length + 1} AND branch_id = $${cols.length + 2} RETURNING ${COLS}`,
          [...cols.map((c) => c[1]), id, branchId],
        );
        await audit(
          {
            userId: req.user!.id,
            branchId,
            action: "update",
            entity: "customer",
            entityId: id,
            before: toDetail(before),
            after: { ...toDetail(rows[0]!), kycReplaced: replacedKyc(input) },
            ip: clientIp(req),
          },
          client,
        );
      });
      res.status(204).end();
    } catch (e) {
      rethrowDuplicate(e);
    }
  }),
);

customersRouter.delete(
  "/:id",
  requirePermission("customers:delete"),
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    const branchId = requireBranch(req);
    await withTransaction(async (client) => {
      const before = await lockCustomer(client, id, branchId);
      // Finance accounts will reference customers without cascade, so a customer with history cannot be deleted.
      await client.query("DELETE FROM customers WHERE id = $1 AND branch_id = $2", [id, branchId]);
      await audit({ userId: req.user!.id, branchId, action: "delete", entity: "customer", entityId: id, before: toDetail(before), ip: clientIp(req) }, client);
    });
    res.status(204).end();
  }),
);

// ---------------------------------------------------------------- reveal (audited)

customersRouter.post(
  "/:id/reveal",
  requirePermission("customers:view"),
  requireReveal,
  revealLimiter,
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    const { field } = revealBody.parse(req.body);
    const branchId = requireBranch(req);
    const column = REVEAL_COLUMN[field];
    const { rows } = await db().query<{ enc: string | null }>(`SELECT ${column} AS enc FROM customers WHERE id = $1 AND branch_id = $2`, [id, branchId]);
    if (!rows[0]) throw new HttpError(404, "Not found");
    if (!rows[0].enc) throw new HttpError(404, "No value is on file");
    // Log first: if the audit write fails, nothing is revealed.
    await audit({ userId: req.user!.id, branchId, action: "reveal_kyc", entity: "customer", entityId: id, after: { field }, ip: clientIp(req) });
    res.setHeader("Cache-Control", "no-store");
    res.json({ value: decryptField(rows[0].enc) });
  }),
);

// ---------------------------------------------------------------- guarantors

async function guarantorValues(v: GuarantorInput): Promise<unknown[]> {
  return [v.name, v.relationship ?? null, v.occupation ?? null, v.address ?? null, v.mobile, v.idType ?? null, v.idNumber ? encryptField(v.idNumber) : null, v.idNumber ? last4(v.idNumber) : null];
}

customersRouter.post(
  "/:id/guarantors",
  requirePermission("customers:edit"),
  asyncHandler(async (req, res) => {
    const customerId = parseId(req.params.id);
    const input = guarantorSchema.parse(req.body);
    const branchId = requireBranch(req);
    const newId = await withTransaction(async (client) => {
      await lockCustomer(client, customerId, branchId);
      const count = await client.query<{ n: string }>("SELECT count(*) AS n FROM guarantors WHERE customer_id = $1", [customerId]);
      if (Number(count.rows[0]!.n) >= MAX_GUARANTORS) throw new HttpError(400, `A customer can have at most ${MAX_GUARANTORS} guarantors`);
      const { rows } = await client.query<GuarantorRow>(
        `INSERT INTO guarantors (customer_id, name, relationship, occupation, address, mobile, id_type, id_enc, id_last4)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${G_COLS}`,
        [customerId, ...(await guarantorValues(input))],
      );
      await audit({ userId: req.user!.id, branchId, action: "create", entity: "guarantor", entityId: rows[0]!.id, after: { customerId, ...toGuarantor(rows[0]!) }, ip: clientIp(req) }, client);
      return rows[0]!.id;
    });
    res.status(201).json({ id: newId });
  }),
);

customersRouter.put(
  "/:id/guarantors/:gid",
  requirePermission("customers:edit"),
  asyncHandler(async (req, res) => {
    const customerId = parseId(req.params.id);
    const gid = parseId(req.params.gid);
    const input = guarantorSchema.parse(req.body);
    const branchId = requireBranch(req);
    await withTransaction(async (client) => {
      await lockCustomer(client, customerId, branchId);
      const before = await client.query<GuarantorRow>(`SELECT ${G_COLS} FROM guarantors WHERE id = $1 AND customer_id = $2 FOR UPDATE`, [gid, customerId]);
      if (!before.rows[0]) throw new HttpError(404, "Not found");
      // As with customers, an ID number left blank on an existing guarantor keeps the one on file.
      const keepId = !input.idType && !input.idNumber && before.rows[0].id_type !== null;
      const v = await guarantorValues(input);
      const { rows } = await client.query<GuarantorRow>(
        `UPDATE guarantors SET name = $1, relationship = $2, occupation = $3, address = $4, mobile = $5,
                id_type = CASE WHEN $9::boolean THEN id_type ELSE $6 END,
                id_enc = CASE WHEN $9::boolean THEN id_enc ELSE $7 END,
                id_last4 = CASE WHEN $9::boolean THEN id_last4 ELSE $8 END,
                updated_at = now()
          WHERE id = $10 AND customer_id = $11 RETURNING ${G_COLS}`,
        [...v, keepId, gid, customerId],
      );
      await audit({ userId: req.user!.id, branchId, action: "update", entity: "guarantor", entityId: gid, before: toGuarantor(before.rows[0]), after: toGuarantor(rows[0]!), ip: clientIp(req) }, client);
    });
    res.status(204).end();
  }),
);

customersRouter.delete(
  "/:id/guarantors/:gid",
  requirePermission("customers:edit"),
  asyncHandler(async (req, res) => {
    const customerId = parseId(req.params.id);
    const gid = parseId(req.params.gid);
    const branchId = requireBranch(req);
    await withTransaction(async (client) => {
      await lockCustomer(client, customerId, branchId);
      const before = await client.query<GuarantorRow>(`SELECT ${G_COLS} FROM guarantors WHERE id = $1 AND customer_id = $2 FOR UPDATE`, [gid, customerId]);
      if (!before.rows[0]) throw new HttpError(404, "Not found");
      await client.query("DELETE FROM guarantors WHERE id = $1", [gid]);
      await audit({ userId: req.user!.id, branchId, action: "delete", entity: "guarantor", entityId: gid, before: toGuarantor(before.rows[0]), ip: clientIp(req) }, client);
    });
    res.status(204).end();
  }),
);

customersRouter.post(
  "/:id/guarantors/:gid/reveal",
  requirePermission("customers:view"),
  requireReveal,
  revealLimiter,
  asyncHandler(async (req, res) => {
    const customerId = parseId(req.params.id);
    const gid = parseId(req.params.gid);
    const branchId = requireBranch(req);
    const { rows } = await db().query<{ enc: string | null }>(
      `SELECT g.id_enc AS enc FROM guarantors g JOIN customers c ON c.id = g.customer_id
        WHERE g.id = $1 AND g.customer_id = $2 AND c.branch_id = $3`,
      [gid, customerId, branchId],
    );
    if (!rows[0]?.enc) throw new HttpError(404, "No value is on file");
    await audit({ userId: req.user!.id, branchId, action: "reveal_kyc", entity: "guarantor", entityId: gid, after: { customerId }, ip: clientIp(req) });
    res.setHeader("Cache-Control", "no-store");
    res.json({ value: decryptField(rows[0].enc) });
  }),
);
