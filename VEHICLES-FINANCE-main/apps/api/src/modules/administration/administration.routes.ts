import { Router, type Request } from "express";
import { z } from "zod";
import { AUDIT_VIEW_ROLES, GLOBAL_BRANCH_ROLES, isRealDate, type AuditRow } from "@vfe/shared";
import { db } from "../../db/pool.js";
import { sendCsv } from "../../http/csv.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent, requirePermission } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";
import { redact } from "../../security/redact.js";

export const administrationRouter = Router();
administrationRouter.use(authenticate, requirePasswordCurrent, requirePermission("administration:view"));
administrationRouter.use((req, _res, next) => {
  if (!AUDIT_VIEW_ROLES.has(req.user!.role)) throw new HttpError(403, "You do not have permission to do this");
  next();
});

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").refine(isRealDate, "Not a real date");
const opt = <T extends z.ZodTypeAny>(s: T) => z.preprocess((v) => (v === "" ? undefined : v), s.optional());
const query = z.object({
  from: opt(date), to: opt(date), userId: opt(z.string().uuid()), branchId: opt(z.string().uuid()),
  action: opt(z.string().max(60)), entity: opt(z.string().max(60)), search: opt(z.string().max(100)),
  sort: z.enum(["at", "user", "action", "entity"]).default("at"), dir: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).max(100000).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25),
  format: z.enum(["json", "csv"]).default("json"),
});
const SORTS = { at: "a.at", user: "lower(u.full_name)", action: "a.action", entity: "a.entity" } as const;
const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const EXPORT_LIMIT = 10_000;

/** Branch-limited readers see entries for their own branches and by people who work in them. */
function scope(req: Request, p: unknown[]): string[] {
  if (GLOBAL_BRANCH_ROLES.has(req.user!.role)) return [];
  p.push(req.user!.branches.map((b) => b.id));
  const i = p.length;
  return [`(a.branch_id = ANY($${i}::uuid[]) OR a.user_id IN (SELECT user_id FROM user_branches WHERE branch_id = ANY($${i}::uuid[])))`];
}

function filters(req: Request, q: z.infer<typeof query>): { where: string; params: unknown[] } {
  const params: unknown[] = [];
  const w = scope(req, params);
  const add = (v: unknown): string => { params.push(v); return `$${params.length}`; };
  if (q.from) w.push(`(a.at AT TIME ZONE 'Asia/Kolkata')::date >= ${add(q.from)}::date`);
  if (q.to) w.push(`(a.at AT TIME ZONE 'Asia/Kolkata')::date <= ${add(q.to)}::date`);
  if (q.userId) w.push(`a.user_id = ${add(q.userId)}`);
  if (q.branchId) w.push(`a.branch_id = ${add(q.branchId)}`);
  if (q.action) w.push(`a.action = ${add(q.action)}`);
  if (q.entity) w.push(`a.entity = ${add(q.entity)}`);
  if (q.search?.trim()) {
    const s = add(`%${escapeLike(q.search.trim())}%`);
    w.push(`(a.action ILIKE ${s} OR a.entity ILIKE ${s} OR a.entity_id ILIKE ${s} OR u.full_name ILIKE ${s} OR u.username ILIKE ${s})`);
  }
  return { where: w.length ? `WHERE ${w.join(" AND ")}` : "", params };
}

const SELECT = `SELECT a.id, a.at, a.user_id, u.full_name AS user_name, a.branch_id, b.name AS branch_name, a.action, a.entity, a.entity_id, a.before_data, a.after_data, a.ip
                  FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN branches b ON b.id = a.branch_id`;
const toRow = (r: Record<string, any>): AuditRow => ({ // eslint-disable-line @typescript-eslint/no-explicit-any
  id: Number(r.id), at: r.at.toISOString(), userId: r.user_id, userName: r.user_name, branchId: r.branch_id, branchName: r.branch_name, action: r.action, entity: r.entity,
  entityId: r.entity_id, before: redact(r.before_data), after: redact(r.after_data), ip: r.ip,
});

administrationRouter.get("/audit", asyncHandler(async (req, res) => {
  const q = query.parse(req.query);
  if (q.from && q.to && q.from > q.to) throw new HttpError(400, "The start date is after the end date", { field: "from" });
  if (q.format === "csv") {
    if (!(req.user && ["super_admin", "company_admin", "auditor"].includes(req.user.role))) throw new HttpError(403, "You do not have permission to do this");
    const { where, params } = filters(req, q);
    const { rows } = await db().query(`${SELECT} ${where} ORDER BY ${SORTS[q.sort]} ${q.dir}, a.id ${q.dir} LIMIT ${EXPORT_LIMIT + 1}`, params);
    if (rows.length > EXPORT_LIMIT) throw new HttpError(422, `More than ${EXPORT_LIMIT.toLocaleString("en-IN")} entries match. Narrow the dates or filters.`);
    await audit({ userId: req.user.id, branchId: req.branchId ?? null, action: "export", entity: "audit_log", after: { rows: rows.length, from: q.from ?? null, to: q.to ?? null, action: q.action ?? null, entity: q.entity ?? null }, ip: clientIp(req) });
    sendCsv(res, `audit-log-${new Date().toISOString().slice(0, 10)}.csv`, ["When (UTC)", "User", "Branch", "Action", "Entity", "Record", "IP", "Before", "After"],
      rows.map(toRow).map((r) => [r.at, r.userName ?? "", r.branchName ?? "", r.action, r.entity, r.entityId ?? "", r.ip ?? "", r.before === null ? "" : JSON.stringify(r.before), r.after === null ? "" : JSON.stringify(r.after)]));
    return;
  }
  const { where, params } = filters(req, q);
  const total = Number((await db().query<{ n: string }>(`SELECT count(*) AS n FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ${where}`, params)).rows[0]!.n);
  const { rows } = await db().query(`${SELECT} ${where} ORDER BY ${SORTS[q.sort]} ${q.dir}, a.id ${q.dir} LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`, params);
  res.json({ rows: rows.map(toRow), total, page: q.page, pageSize: q.pageSize });
}));

/** Values for the filter drop-downs, limited to what this reader may see. */
administrationRouter.get("/audit/facets", asyncHandler(async (req, res) => {
  const params: unknown[] = [];
  const w = scope(req, params);
  const where = w.length ? `WHERE ${w.join(" AND ")}` : "";
  const [actions, entities, users] = await Promise.all([
    db().query<{ v: string }>(`SELECT DISTINCT a.action AS v FROM audit_logs a ${where} ORDER BY 1`, params),
    db().query<{ v: string }>(`SELECT DISTINCT a.entity AS v FROM audit_logs a ${where} ORDER BY 1`, params),
    db().query<{ id: string; name: string }>(`SELECT DISTINCT u.id, u.full_name AS name FROM audit_logs a JOIN users u ON u.id = a.user_id ${where} ORDER BY 2`, params),
  ]);
  res.json({ actions: actions.rows.map((r) => r.v), entities: entities.rows.map((r) => r.v), users: users.rows });
}));
