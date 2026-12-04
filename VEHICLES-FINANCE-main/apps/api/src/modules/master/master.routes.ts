import { Router, type Request, type RequestHandler } from "express";
import { z } from "zod";
import {
  GLOBAL_BRANCH_ROLES,
  buildResourceSchema,
  hasPermission,
  resourceBySlug,
  toSnake,
  type Action,
  type ResourceSpec,
} from "@vfe/shared";
import { db, withTransaction } from "../../db/pool.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent, resolveBranch } from "../../http/middleware.js";
import { csvCell } from "../../http/csv.js";
import { audit } from "../../security/audit.js";

declare module "express-serve-static-core" {
  interface Request {
    spec?: ResourceSpec;
  }
}

const idSchema = z.string().uuid();
const EXPORT_LIMIT = 10_000;

/** Column and alias lists come only from the shared specs (constants), never from request input. */
const selectList = (spec: ResourceSpec): string =>
  ["id", ...spec.fields.map((f) => `${toSnake(f.key)} AS "${f.key}"`), `created_at AS "createdAt"`, `updated_at AS "updatedAt"`].join(", ");

/** The module comes from the list being asked for, so the rule is resolved per request. `dynamicPermission` lets the route inventory know. */
const can = (action: Action): RequestHandler & { dynamicPermission: Action } =>
  Object.assign<RequestHandler, { dynamicPermission: Action }>(
    (req, _res, next) => {
      const spec = req.spec!;
      if (!hasPermission(req.user!.role, `${spec.module}:${action}`)) throw new HttpError(403, "You do not have permission to do this");
      next();
    },
    { dynamicPermission: action },
  );

const loadSpec: RequestHandler = (req, _res, next) => {
  const spec = resourceBySlug(String(req.params.slug));
  if (!spec) throw new HttpError(404, "Unknown master list");
  req.spec = spec;
  next();
};

/** Builds the row-visibility WHERE fragment for the current user and starts the parameter list. */
function scopeClause(req: Request): { where: string[]; params: unknown[] } {
  const spec = req.spec!;
  const user = req.user!;
  const where: string[] = [];
  const params: unknown[] = [];
  if (spec.scope === "branch") {
    if (!req.branchId) throw new HttpError(400, "Select a branch first");
    params.push(req.branchId);
    where.push(`branch_id = $${params.length}`);
  } else if (spec.scope === "userBranches" && !GLOBAL_BRANCH_ROLES.has(user.role)) {
    params.push(user.branches.map((b) => b.id));
    where.push(`id = ANY($${params.length}::uuid[])`);
  }
  return { where, params };
}

const listQuery = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(["active", "inactive"]).optional(),
  sort: z.string().max(40).optional(),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

function buildList(req: Request) {
  const spec = req.spec!;
  const q = listQuery.parse(req.query);
  const { where, params } = scopeClause(req);

  if (q.search) {
    params.push(`%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where.push(`(${spec.searchKeys.map((k) => `${toSnake(k)} ILIKE $${params.length}`).join(" OR ")})`);
  }
  if (q.status && spec.fields.some((f) => f.key === "status")) {
    params.push(q.status);
    where.push(`status = $${params.length}`);
  }

  // Sort column must be one of the spec's own keys; anything else falls back to the default.
  const sortKey = [...spec.fields.map((f) => f.key), "createdAt"].includes(q.sort ?? "") ? q.sort! : spec.defaultSort;
  const orderBy = `${sortKey === "createdAt" ? "created_at" : toSnake(sortKey)} ${q.dir === "desc" ? "DESC" : "ASC"}, id`;
  return { q, where: where.length ? `WHERE ${where.join(" AND ")}` : "", params, orderBy };
}

export const masterRouter = Router();
masterRouter.use(authenticate, requirePasswordCurrent);

masterRouter.get(
  "/:slug",
  loadSpec,
  resolveBranch,
  can("view"),
  asyncHandler(async (req, res) => {
    const spec = req.spec!;
    const { q, where, params, orderBy } = buildList(req);
    const [rows, count] = await Promise.all([
      db().query(`SELECT ${selectList(spec)} FROM ${spec.table} ${where} ORDER BY ${orderBy} LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`, params),
      db().query<{ n: string }>(`SELECT count(*) AS n FROM ${spec.table} ${where}`, params),
    ]);
    res.json({ rows: rows.rows, total: Number(count.rows[0]!.n), page: q.page, pageSize: q.pageSize });
  }),
);

masterRouter.get(
  "/:slug/export",
  loadSpec,
  resolveBranch,
  can("export"),
  asyncHandler(async (req, res) => {
    const spec = req.spec!;
    const { where, params, orderBy } = buildList(req);
    const { rows } = await db().query(`SELECT ${selectList(spec)} FROM ${spec.table} ${where} ORDER BY ${orderBy} LIMIT ${EXPORT_LIMIT}`, params);
    const header = spec.fields.map((f) => csvCell(f.label)).join(",");
    const lines = rows.map((r) => spec.fields.map((f) => csvCell((r as Record<string, unknown>)[f.key])).join(","));
    await audit({ userId: req.user!.id, branchId: req.branchId ?? null, action: "export", entity: `master:${spec.slug}`, after: { rows: rows.length }, ip: clientIp(req) });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${spec.slug}.csv"`);
    res.send(`﻿${[header, ...lines].join("\r\n")}\r\n`);
  }),
);

masterRouter.get(
  "/:slug/:id",
  loadSpec,
  resolveBranch,
  can("view"),
  asyncHandler(async (req, res) => {
    const spec = req.spec!;
    const id = idSchema.safeParse(req.params.id);
    if (!id.success) throw new HttpError(404, "Not found");
    const { where, params } = scopeClause(req);
    params.push(id.data);
    const { rows } = await db().query(`SELECT ${selectList(spec)} FROM ${spec.table} WHERE ${[...where, `id = $${params.length}`].join(" AND ")}`, params);
    if (!rows[0]) throw new HttpError(404, "Not found");
    res.json({ record: rows[0] });
  }),
);

masterRouter.post(
  "/:slug",
  loadSpec,
  resolveBranch,
  can("create"),
  asyncHandler(async (req, res) => {
    const spec = req.spec!;
    const values = buildResourceSchema(spec).parse(req.body);
    const cols = spec.fields.map((f) => toSnake(f.key));
    const params: unknown[] = spec.fields.map((f) => values[f.key] ?? null);
    if (spec.scope === "branch") {
      if (!req.branchId) throw new HttpError(400, "Select a branch first");
      cols.push("branch_id");
      params.push(req.branchId);
    }
    const id = await withTransaction(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO ${spec.table} (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
        params,
      );
      const newId = rows[0]!.id;
      await audit({ userId: req.user!.id, branchId: req.branchId ?? null, action: "create", entity: `master:${spec.slug}`, entityId: newId, after: values, ip: clientIp(req) }, client);
      return newId;
    });
    res.status(201).json({ id });
  }),
);

masterRouter.put(
  "/:slug/:id",
  loadSpec,
  resolveBranch,
  can("edit"),
  asyncHandler(async (req, res) => {
    const spec = req.spec!;
    const id = idSchema.safeParse(req.params.id);
    if (!id.success) throw new HttpError(404, "Not found");
    const values = buildResourceSchema(spec).parse(req.body);
    const { where, params } = scopeClause(req);

    await withTransaction(async (client) => {
      params.push(id.data);
      const idParam = params.length;
      const before = await client.query(`SELECT ${selectList(spec)} FROM ${spec.table} WHERE ${[...where, `id = $${idParam}`].join(" AND ")} FOR UPDATE`, params);
      if (!before.rows[0]) throw new HttpError(404, "Not found");

      const setParams = spec.fields.map((f) => values[f.key] ?? null);
      const sets = spec.fields.map((f, i) => `${toSnake(f.key)} = $${i + 1}`);
      // Reuse scope params after the SET params.
      const scopeShift = where.map((w) => w.replace(/\$(\d+)/g, (_, n) => `$${Number(n) + setParams.length}`));
      const all = [...setParams, ...params];
      await client.query(
        `UPDATE ${spec.table} SET ${sets.join(", ")}, updated_at = now() WHERE ${[...scopeShift, `id = $${idParam + setParams.length}`].join(" AND ")}`,
        all,
      );
      await audit(
        { userId: req.user!.id, branchId: req.branchId ?? null, action: "update", entity: `master:${spec.slug}`, entityId: id.data, before: before.rows[0], after: values, ip: clientIp(req) },
        client,
      );
    });
    res.status(204).end();
  }),
);

masterRouter.delete(
  "/:slug/:id",
  loadSpec,
  resolveBranch,
  can("delete"),
  asyncHandler(async (req, res) => {
    const spec = req.spec!;
    if (!spec.allowDelete) throw new HttpError(405, `${spec.plural} cannot be deleted. Mark the record inactive instead.`);
    const id = idSchema.safeParse(req.params.id);
    if (!id.success) throw new HttpError(404, "Not found");
    const { where, params } = scopeClause(req);

    await withTransaction(async (client) => {
      params.push(id.data);
      const before = await client.query(`SELECT ${selectList(spec)} FROM ${spec.table} WHERE ${[...where, `id = $${params.length}`].join(" AND ")} FOR UPDATE`, params);
      if (!before.rows[0]) throw new HttpError(404, "Not found");
      await client.query(`DELETE FROM ${spec.table} WHERE ${[...where, `id = $${params.length}`].join(" AND ")}`, params);
      await audit({ userId: req.user!.id, branchId: req.branchId ?? null, action: "delete", entity: `master:${spec.slug}`, entityId: id.data, before: before.rows[0], ip: clientIp(req) }, client);
    });
    res.status(204).end();
  }),
);
