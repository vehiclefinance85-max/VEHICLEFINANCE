import { createHash } from "node:crypto";
import { Router, raw, type Request, type RequestHandler } from "express";
import type pg from "pg";
import { z } from "zod";
import {
  DOCUMENT_CATEGORY_VALUES,
  DOCUMENT_ENTITIES,
  DOCUMENT_ENTITY_KEYS,
  DOCUMENT_MAX_BYTES,
  DOCUMENT_MIME_TYPES,
  KYC_REVEAL_ROLES,
  documentUploadQuery,
  documentVoidSchema,
  hasPermission,
  sniffMime,
  type Action,
  type DocumentEntity,
  type DocumentRow,
} from "@vfe/shared";
import { db, withTransaction } from "../../db/pool.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent, resolveBranch } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";

const MAX_PER_RECORD = 50;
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

/** The module comes from the kind of record the document is attached to, so the rule is resolved per request. `dynamicPermission` lets the route inventory know. */
const dynamic = (action: Action): RequestHandler & { dynamicPermission: Action } =>
  Object.assign<RequestHandler, { dynamicPermission: Action }>((_req, _res, next) => next(), { dynamicPermission: action });
const needs = (req: Request, entity: DocumentEntity, action: Action): void => {
  if (!hasPermission(req.user!.role, `${DOCUMENT_ENTITIES[entity].module}:${action}`)) throw new HttpError(403, "You do not have permission to do this");
};

const LABEL_SQL = `CASE d.entity_type
    WHEN 'customer' THEN c.customer_no || ' · ' || c.party_name
    WHEN 'vehicle' THEN v.vehicle_no || COALESCE(' · ' || v.registration_no, '')
    WHEN 'finance_account' THEN f.account_no
    ELSE r.case_no END`;
const FROM = `FROM documents d
  LEFT JOIN customers c ON d.entity_type = 'customer' AND c.id = d.entity_id
  LEFT JOIN vehicles v ON d.entity_type = 'vehicle' AND v.id = d.entity_id
  LEFT JOIN finance_accounts f ON d.entity_type = 'finance_account' AND f.id = d.entity_id
  LEFT JOIN recovery_cases r ON d.entity_type = 'recovery_case' AND r.id = d.entity_id
  LEFT JOIN users u ON u.id = d.uploaded_by`;
const COLS = `d.id, d.entity_type, d.entity_id, ${LABEL_SQL} AS entity_label, d.category, d.title, d.original_name, d.mime_type, d.size_bytes,
  d.sha256, u.full_name AS uploader, d.uploaded_at, d.voided_at, d.void_reason`;

interface Row {
  id: string; entity_type: DocumentEntity; entity_id: string; entity_label: string | null; category: DocumentRow["category"]; title: string;
  original_name: string; mime_type: DocumentRow["mimeType"]; size_bytes: number; sha256: string; uploader: string | null; uploaded_at: Date;
  voided_at: Date | null; void_reason: string | null;
}
const toRow = (r: Row): DocumentRow => ({
  id: r.id, entityType: r.entity_type, entityId: r.entity_id, entityLabel: r.entity_label ?? "", category: r.category, title: r.title,
  originalName: r.original_name, mimeType: r.mime_type, sizeBytes: r.size_bytes, sha256: r.sha256, uploadedByName: r.uploader,
  uploadedAt: r.uploaded_at.toISOString(), voidedAt: r.voided_at?.toISOString() ?? null, voidReason: r.void_reason,
});

/** Confirms the record exists in this branch, so a document can never be attached across branches. */
async function entityExists(client: pg.Pool | pg.PoolClient, type: DocumentEntity, id: string, branchId: string): Promise<boolean> {
  const table = { customer: "customers", vehicle: "vehicles", finance_account: "finance_accounts", recovery_case: "recovery_cases" }[type];
  return (await client.query(`SELECT 1 FROM ${table} WHERE id = $1 AND branch_id = $2`, [id, branchId])).rows.length > 0;
}

/** Keeps only characters that are safe in a file name; the stored name is a label, never a path. */
const cleanName = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u001f\u007f"\\/:*?<>|]/g, "_").replace(/^\.+/, "").slice(0, 200) || "document";

const listQuery = z.object({
  entityType: z.enum(DOCUMENT_ENTITY_KEYS).optional(),
  entityId: z.string().uuid().optional(),
  category: z.enum(DOCUMENT_CATEGORY_VALUES).optional(),
  search: z.string().trim().max(100).optional(),
  includeVoided: z.enum(["true"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export const documentsRouter = Router();
documentsRouter.use(authenticate, requirePasswordCurrent, resolveBranch);

documentsRouter.get("/", dynamic("view"), asyncHandler(async (req, res) => {
  const q = listQuery.parse(req.query);
  if (q.entityId && !q.entityType) throw new HttpError(400, "Say which kind of record the documents belong to", { field: "entityType" });
  if (q.entityType) needs(req, q.entityType, "view");
  const allowed = DOCUMENT_ENTITY_KEYS.filter((e) => hasPermission(req.user!.role, `${DOCUMENT_ENTITIES[e].module}:view`));
  const params: unknown[] = [requireBranch(req), allowed];
  const where = ["d.branch_id = $1", "d.entity_type = ANY($2)"];
  if (q.entityType) { params.push(q.entityType); where.push(`d.entity_type = $${params.length}`); }
  if (q.entityId) { params.push(q.entityId); where.push(`d.entity_id = $${params.length}`); }
  if (q.category) { params.push(q.category); where.push(`d.category = $${params.length}`); }
  if (!q.includeVoided) where.push("d.voided_at IS NULL");
  if (q.search) {
    params.push(`%${escapeLike(q.search)}%`);
    const t = `$${params.length}`;
    where.push(`(d.title ILIKE ${t} OR d.original_name ILIKE ${t} OR (${LABEL_SQL}) ILIKE ${t})`);
  }
  const w = `WHERE ${where.join(" AND ")}`;
  const total = Number((await db().query<{ n: string }>(`SELECT count(*) AS n ${FROM} ${w}`, params)).rows[0]!.n);
  const rows = (await db().query<Row>(`SELECT ${COLS} ${FROM} ${w} ORDER BY d.uploaded_at DESC, d.id LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`, params)).rows;
  res.json({ rows: rows.map(toRow), total, page: q.page, pageSize: q.pageSize });
}));

/* The file arrives as the raw request body (not multipart), with the details in the query string. Only the three accepted types are read at all. */
const rawBody = raw({ type: [...DOCUMENT_MIME_TYPES], limit: DOCUMENT_MAX_BYTES });

documentsRouter.post("/", dynamic("edit"), rawBody, asyncHandler(async (req, res) => {
  const q = documentUploadQuery.parse(req.query);
  needs(req, q.entityType, "edit");
  const branchId = requireBranch(req);
  const body: unknown = req.body;
  if (!Buffer.isBuffer(body)) throw new HttpError(415, "Only PDF, PNG and JPEG files can be uploaded");
  if (body.length === 0) throw new HttpError(400, "The file is empty", { field: "file" });
  const declared = (req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const real = sniffMime(body);
  if (!real || real !== declared) throw new HttpError(415, "The file's contents do not match a PDF, PNG or JPEG, or do not match the type it was sent as");
  const sha256 = createHash("sha256").update(body).digest("hex");
  const name = cleanName(q.filename);

  const row = await withTransaction(async (client) => {
    if (!(await entityExists(client, q.entityType, q.entityId, branchId))) throw new HttpError(404, "That record was not found in this branch");
    // Serialise uploads to one record so the per-record cap and the duplicate check cannot be raced past.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`doc:${q.entityId}`]);
    const have = await client.query<{ n: string; dup: boolean }>(
      "SELECT count(*) AS n, bool_or(sha256 = $2) AS dup FROM documents WHERE entity_id = $1 AND voided_at IS NULL", [q.entityId, sha256]);
    if (Number(have.rows[0]!.n) >= MAX_PER_RECORD) throw new HttpError(409, `A record can hold at most ${MAX_PER_RECORD} documents`);
    if (have.rows[0]!.dup) throw new HttpError(409, "This exact file is already attached to the record", { field: "file" });
    const ins = await client.query<{ id: string }>(
      `INSERT INTO documents (branch_id, entity_type, entity_id, category, title, original_name, mime_type, size_bytes, sha256, content, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [branchId, q.entityType, q.entityId, q.category, q.title, name, real, body.length, sha256, body, req.user!.id]);
    const id = ins.rows[0]!.id;
    await audit({ userId: req.user!.id, branchId, action: "document_uploaded", entity: "document", entityId: id,
      after: { entityType: q.entityType, entityId: q.entityId, category: q.category, title: q.title, originalName: name, mimeType: real, sizeBytes: body.length, sha256 }, ip: clientIp(req) }, client);
    return (await client.query<Row>(`SELECT ${COLS} ${FROM} WHERE d.id = $1`, [id])).rows[0]!;
  });
  res.status(201).json({ document: toRow(row) });
}));

async function loadOwn(req: Request, id: string): Promise<Row> {
  const r = (await db().query<Row>(`SELECT ${COLS} ${FROM} WHERE d.id = $1 AND d.branch_id = $2`, [id, requireBranch(req)])).rows[0];
  if (!r) throw new HttpError(404, "Not found");
  return r;
}

documentsRouter.get("/:id/download", dynamic("view"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const d = await loadOwn(req, id);
  needs(req, d.entity_type, "view");
  // An identity document shows the full ID number, so it follows the same role rule as revealing that number.
  if (d.category === "identity" && !KYC_REVEAL_ROLES.has(req.user!.role)) throw new HttpError(403, "Your role cannot open identity documents");
  const file = (await db().query<{ content: Buffer }>("SELECT content FROM documents WHERE id = $1", [id])).rows[0]!;
  await audit({ userId: req.user!.id, branchId: req.branchId ?? null, action: "document_downloaded", entity: "document", entityId: id, after: { title: d.title, category: d.category }, ip: clientIp(req) });
  res.setHeader("Content-Type", d.mime_type);
  res.setHeader("Content-Length", String(file.content.length));
  res.setHeader("Content-Disposition", `attachment; filename="document"; filename*=UTF-8''${encodeURIComponent(d.original_name)}`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
  res.end(file.content);
}));

documentsRouter.post("/:id/void", dynamic("edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const input = documentVoidSchema.parse(req.body);
  const branchId = requireBranch(req);
  const row = await withTransaction(async (client) => {
    const d = (await client.query<Row>(`SELECT ${COLS} ${FROM} WHERE d.id = $1 AND d.branch_id = $2 FOR UPDATE OF d`, [id, branchId])).rows[0];
    if (!d) throw new HttpError(404, "Not found");
    needs(req, d.entity_type, "edit");
    if (d.voided_at) throw new HttpError(409, "This document is already voided");
    await client.query("UPDATE documents SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE id = $1", [id, req.user!.id, input.reason]);
    await audit({ userId: req.user!.id, branchId, action: "document_voided", entity: "document", entityId: id, before: { title: d.title, category: d.category }, after: { reason: input.reason }, ip: clientIp(req) }, client);
    return (await client.query<Row>(`SELECT ${COLS} ${FROM} WHERE d.id = $1`, [id])).rows[0]!;
  });
  res.json({ document: toRow(row) });
}));
