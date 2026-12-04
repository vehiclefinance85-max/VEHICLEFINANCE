import { Router, type Request } from "express";
import { z } from "zod";
import {
  REPORT_ROW_LIMIT,
  applyView,
  hasPermission,
  isRealDate,
  totalsOf,
  type CatalogEntry,
  type Permission,
  type ReportFilter,
  type ReportResult,
} from "@vfe/shared";
import { db } from "../../db/pool.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent, requirePermission, resolveBranch } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";
import { loadCompany } from "../settings/settings.routes.js";
import { LINKED_REPORTS, REPORT_DEFS, reportDef, type ReportCtx } from "./definitions.js";
import { fileBase, toCsv, toPdf, toXlsx } from "./exporters.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").refine(isRealDate, "Not a real date");
const uuid = z.string().uuid();
const opt = <T extends z.ZodTypeAny>(s: T) => z.preprocess((v) => (v === "" ? undefined : v), s.optional());

const query = z.object({
  from: opt(date), to: opt(date), customerId: opt(uuid), accountId: opt(uuid), bookId: opt(uuid),
  status: opt(z.string().max(30)), bucket: opt(z.string().max(30)), mode: opt(z.string().max(30)),
  search: opt(z.string().max(100)), sort: opt(z.string().max(40)),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  format: z.enum(["json", "csv", "xlsx", "pdf"]).default("json"),
});

const MAX_SPAN_DAYS = 366 * 20;

export const reportsRouter = Router();
reportsRouter.use(authenticate, requirePasswordCurrent, resolveBranch, requirePermission("reports:view"));

reportsRouter.get("/catalog", asyncHandler(async (req, res) => {
  const role = req.user!.role;
  const canExport = hasPermission(role, "reports:export");
  const entries: CatalogEntry[] = [];
  for (const d of REPORT_DEFS) {
    const { columns: _c, ...meta } = d.meta;
    entries.push({ ...meta, path: null, canExport });
  }
  for (const l of LINKED_REPORTS) {
    if (!hasPermission(role, l.needs as Permission)) continue;
    entries.push({ ...l.meta, path: l.meta.path ?? null, canExport: hasPermission(role, l.exportNeeds as Permission) });
  }
  res.json({ reports: entries.sort((a, b) => a.title.localeCompare(b.title)) });
}));

/** Receipt books of the selected branch, for the checklist's book filter. */
reportsRouter.get("/books", asyncHandler(async (req, res) => {
  if (!req.branchId) throw new HttpError(400, "Select a branch first");
  const r = await db().query(`SELECT id, code, description FROM book_numbers WHERE branch_id = $1 ORDER BY lower(code)`, [req.branchId]);
  res.json({ rows: r.rows });
}));

reportsRouter.get("/:slug", asyncHandler(async (req: Request, res) => {
  const def = reportDef(String(req.params.slug));
  if (!def) throw new HttpError(404, "Not found");
  const q = query.parse(req.query);
  if (q.format !== "json" && !hasPermission(req.user!.role, "reports:export")) throw new HttpError(403, "You do not have permission to do this");
  if (def.needsBranch && !req.branchId) throw new HttpError(400, "Select a branch first");

  const today = (await db().query<{ d: string }>(`SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS d`)).rows[0]!.d;
  const filters = def.meta.filters;
  const period = filters.find((f): f is Extract<ReportFilter, { kind: "period" }> => f.kind === "period");
  let from = today, to = today;
  if (period?.range === "fy") {
    const y = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 4 ? 1 : 0);
    from = q.from ?? `${y}-04-01`;
    to = q.to ?? today;
  } else if (period?.range === "asOn") {
    to = q.to ?? today;
    from = to;
  }
  if (from > to) throw new HttpError(400, "The start date is after the end date", { field: "from" });
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_SPAN_DAYS) throw new HttpError(400, "Choose a period of 20 years or less", { field: "from" });

  const ctx: ReportCtx = { branchId: req.branchId ?? null, branchIds: req.user!.branches.map((b) => b.id), from, to, today };
  const filtersText: string[] = [];
  for (const f of filters) {
    if (f.kind === "customer" && q.customerId) {
      const r = await db().query<{ n: string }>(`SELECT customer_no || ' ' || party_name AS n FROM customers WHERE id = $1 AND branch_id = $2`, [q.customerId, req.branchId]);
      if (!r.rows[0]) throw new HttpError(404, "Customer not found");
      ctx.customerId = q.customerId;
      filtersText.push(`Customer: ${r.rows[0].n}`);
    } else if (f.kind === "account" && q.accountId) {
      const r = await db().query<{ n: string }>(`SELECT account_no AS n FROM finance_accounts WHERE id = $1 AND branch_id = $2`, [q.accountId, req.branchId]);
      if (!r.rows[0]) throw new HttpError(404, "Account not found");
      ctx.accountId = q.accountId;
      filtersText.push(`Account: ${r.rows[0].n}`);
    } else if (f.kind === "select") {
      if (f.key === "bookId") {
        if (!q.bookId) continue;
        const r = await db().query<{ n: string }>(`SELECT code AS n FROM book_numbers WHERE id = $1 AND branch_id = $2`, [q.bookId, req.branchId]);
        if (!r.rows[0]) throw new HttpError(404, "Receipt book not found");
        ctx.bookId = q.bookId;
        filtersText.push(`${f.label}: ${r.rows[0].n}`);
        continue;
      }
      const value = q[f.key] ?? (f.allLabel ? undefined : f.options[0]?.value);
      if (value === undefined) continue;
      const opt = f.options.find((o) => o.value === value);
      if (!opt) throw new HttpError(400, `Unknown ${f.label.toLowerCase()}`, { field: f.key });
      ctx[f.key] = value;
      filtersText.push(`${f.label}: ${opt.label}`);
    }
  }
  if (q.search?.trim()) filtersText.push(`Search: "${q.search.trim()}"`);

  const out = await def.run(ctx);
  if (out.rows.length > REPORT_ROW_LIMIT) throw new HttpError(422, `This report has more than ${REPORT_ROW_LIMIT.toLocaleString("en-IN")} rows. Narrow the dates or filters.`);
  const columns = out.columns ?? def.meta.columns;
  const viewed = applyView(out.rows, columns, { search: q.search, sort: q.sort, dir: q.dir });
  const branchLabel = def.needsBranch ? (req.user!.branches.find((b) => b.id === req.branchId)?.name ?? "") : req.user!.branches.length > 1 ? "All your branches" : (req.user!.branches[0]?.name ?? "");
  const generatedAt = new Date().toISOString();
  const full: ReportResult = {
    slug: def.meta.slug, title: def.meta.title, companyName: (await loadCompany()).companyName, branchLabel, from: period?.range === "fy" ? from : null, to: period ? to : null, columns,
    rows: viewed, total: viewed.length, page: 1, pageSize: viewed.length, totals: totalsOf(viewed, columns), filtersText, generatedAt,
    ...(out.note ? { note: out.note } : {}),
  };

  if (q.format === "json") {
    const start = (q.page - 1) * q.pageSize;
    res.json({ ...full, rows: viewed.slice(start, start + q.pageSize), page: q.page, pageSize: q.pageSize });
    return;
  }

  await audit({ userId: req.user!.id, branchId: req.branchId ?? null, action: "export", entity: "report", after: { report: def.meta.slug, format: q.format, rows: viewed.length, from: full.from, to: full.to, filters: filtersText }, ip: clientIp(req) });
  const name = fileBase(full);
  if (q.format === "csv") {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${name}.csv"`);
    res.send(toCsv(full));
  } else if (q.format === "xlsx") {
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${name}.xlsx"`);
    res.send(await toXlsx(full));
  } else {
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${name}.pdf"`);
    res.send(await toPdf(full));
  }
}));
