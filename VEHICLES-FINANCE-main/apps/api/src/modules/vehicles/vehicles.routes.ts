import { Router, type Request } from "express";
import type pg from "pg";
import { z } from "zod";
import {
  INSURANCE_DUE_SOON_DAYS,
  VEHICLE_CATEGORIES,
  insuranceStatus,
  normalizeVehicleId,
  vehicleSchema,
  type InsuranceSummary,
  type VehicleDetail,
  type VehicleInput,
} from "@vfe/shared";
import { db, withTransaction } from "../../db/pool.js";
import { sendCsv } from "../../http/csv.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent, requirePermission, resolveBranch } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";

const EXPORT_LIMIT = 10_000;

/** "Today" for due dates is the business day in India, not the database server's UTC day. */
const TODAY = "(now() AT TIME ZONE 'Asia/Kolkata')::date";

const FROM = `FROM vehicles v LEFT JOIN customers c ON c.id = v.customer_id LEFT JOIN dealers d ON d.id = v.dealer_id`;
const COLS = `v.id, v.vehicle_no, v.registration_no, v.category, v.manufacturer, v.model, v.wheels, v.vehicle_type, v.condition,
  v.engine_no, v.chassis_no, v.insurance_due_date::text AS insurance_due_date, (v.insurance_due_date - ${TODAY}) AS insurance_days,
  v.status, v.customer_id, c.customer_no, c.party_name AS customer_name, v.dealer_id, d.name AS dealer_name, v.created_at, v.updated_at`;

interface VehicleRow {
  id: string;
  vehicle_no: string;
  registration_no: string | null;
  category: string;
  manufacturer: string;
  model: string;
  wheels: number;
  vehicle_type: string;
  condition: string;
  engine_no: string;
  chassis_no: string;
  insurance_due_date: string | null;
  insurance_days: number | null;
  status: "active" | "inactive";
  customer_id: string | null;
  customer_no: string | null;
  customer_name: string | null;
  dealer_id: string | null;
  dealer_name: string | null;
  created_at: Date;
  updated_at: Date;
}

const toDetail = (r: VehicleRow): VehicleDetail => ({
  id: r.id,
  vehicleNo: r.vehicle_no,
  registrationNo: r.registration_no,
  category: r.category,
  manufacturer: r.manufacturer,
  model: r.model,
  customerId: r.customer_id,
  customerNo: r.customer_no,
  customerName: r.customer_name,
  insuranceDueDate: r.insurance_due_date,
  insuranceDays: r.insurance_days,
  status: r.status,
  wheels: r.wheels,
  vehicleType: r.vehicle_type,
  condition: r.condition,
  engineNo: r.engine_no,
  chassisNo: r.chassis_no,
  dealerId: r.dealer_id,
  dealerName: r.dealer_name,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

const DUPLICATES: Record<string, { field: string; message: string }> = {
  vehicles_registration_idx: { field: "registrationNo", message: "A vehicle with this registration number is already registered" },
  vehicles_engine_idx: { field: "engineNo", message: "A vehicle with this engine number is already registered" },
  vehicles_chassis_idx: { field: "chassisNo", message: "A vehicle with this chassis number is already registered" },
};

/** Says a duplicate exists without saying which customer or branch holds it. */
function rethrowDuplicate(err: unknown): never {
  const e = err as { code?: string; constraint?: string };
  const hit = e?.code === "23505" ? DUPLICATES[e.constraint ?? ""] : undefined;
  if (hit) throw new HttpError(409, hit.message, { field: hit.field });
  throw err;
}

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

/** The customer must belong to the same branch, and the dealer must exist. Both failures point at the field. */
async function assertLinks(client: pg.Pool | pg.PoolClient, input: VehicleInput, branchId: string): Promise<void> {
  if (input.customerId) {
    const r = await client.query("SELECT 1 FROM customers WHERE id = $1 AND branch_id = $2", [input.customerId, branchId]);
    if (!r.rows[0]) throw new HttpError(400, "Customer not found in this branch", { field: "customerId" });
  }
  if (input.dealerId) {
    const r = await client.query("SELECT 1 FROM dealers WHERE id = $1", [input.dealerId]);
    if (!r.rows[0]) throw new HttpError(400, "Dealer not found", { field: "dealerId" });
  }
}

const SORTS: Record<string, string> = {
  vehicleNo: "v.vehicle_no",
  registrationNo: "v.registration_no",
  manufacturer: "lower(v.manufacturer)",
  model: "lower(v.model)",
  category: "v.category",
  customerName: "lower(c.party_name)",
  insuranceDueDate: "v.insurance_due_date",
  status: "v.status",
  createdAt: "v.created_at",
};

const INSURANCE_FILTERS = {
  expired: `v.insurance_due_date < ${TODAY}`,
  due_soon: `v.insurance_due_date BETWEEN ${TODAY} AND ${TODAY} + ${INSURANCE_DUE_SOON_DAYS}`,
  valid: `v.insurance_due_date > ${TODAY} + ${INSURANCE_DUE_SOON_DAYS}`,
  missing: "v.insurance_due_date IS NULL",
} as const;

const listQuery = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(["active", "inactive"]).optional(),
  category: z.enum(VEHICLE_CATEGORIES.map((c) => c.value) as [string, ...string[]]).optional(),
  insurance: z.enum(["expired", "due_soon", "valid", "missing"]).optional(),
  customerId: z.string().uuid().optional(),
  /** Vehicle-picker filters for finance: active vehicles with no open account, owned by nobody or by this customer. */
  available: z.enum(["true"]).optional(),
  forCustomer: z.string().uuid().optional(),
  sort: z.string().max(40).optional(),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

function buildList(req: Request) {
  const q = listQuery.parse(req.query);
  const params: unknown[] = [requireBranch(req)];
  const where = ["v.branch_id = $1"];

  if (q.search) {
    params.push(`%${escapeLike(q.search)}%`);
    const text = `$${params.length}`;
    const parts = [`v.vehicle_no ILIKE ${text}`, `v.manufacturer ILIKE ${text}`, `v.model ILIKE ${text}`, `c.party_name ILIKE ${text}`, `c.customer_no ILIKE ${text}`];
    // "ap 39 ab 1234" should find AP39AB1234, so identifiers are also matched in their normalised form.
    const compact = normalizeVehicleId(q.search);
    if (compact.length > 0) {
      params.push(`%${escapeLike(compact)}%`);
      const id = `$${params.length}`;
      parts.push(`v.registration_no ILIKE ${id}`, `v.engine_no ILIKE ${id}`, `v.chassis_no ILIKE ${id}`);
    }
    where.push(`(${parts.join(" OR ")})`);
  }
  if (q.status) {
    params.push(q.status);
    where.push(`v.status = $${params.length}`);
  }
  if (q.category) {
    params.push(q.category);
    where.push(`v.category = $${params.length}`);
  }
  if (q.customerId) {
    params.push(q.customerId);
    where.push(`v.customer_id = $${params.length}`);
  }
  if (q.available) where.push(`v.status = 'active' AND NOT EXISTS (SELECT 1 FROM finance_accounts fa WHERE fa.vehicle_id = v.id AND fa.status <> 'closed')`);
  if (q.forCustomer) {
    params.push(q.forCustomer);
    where.push(`(v.customer_id IS NULL OR v.customer_id = $${params.length})`);
  }
  if (q.insurance) where.push(INSURANCE_FILTERS[q.insurance]);

  const known = q.sort && SORTS[q.sort];
  const orderBy = `${known || "v.created_at"} ${known ? (q.dir === "desc" ? "DESC" : "ASC") : "DESC"} NULLS LAST, v.id`;
  return { q, params, where: `WHERE ${where.join(" AND ")}`, orderBy };
}

export const vehiclesRouter = Router();
vehiclesRouter.use(authenticate, requirePasswordCurrent, resolveBranch);

vehiclesRouter.get(
  "/",
  requirePermission("vehicles:view"),
  asyncHandler(async (req, res) => {
    const { q, params, where, orderBy } = buildList(req);
    const [rows, count] = await Promise.all([
      db().query<VehicleRow>(`SELECT ${COLS} ${FROM} ${where} ORDER BY ${orderBy} LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`, params),
      db().query<{ n: string }>(`SELECT count(*) AS n ${FROM} ${where}`, params),
    ]);
    res.json({ rows: rows.rows.map(toDetail), total: Number(count.rows[0]!.n), page: q.page, pageSize: q.pageSize });
  }),
);

vehiclesRouter.get(
  "/insurance-summary",
  requirePermission("vehicles:view"),
  asyncHandler(async (req, res) => {
    const branchId = requireBranch(req);
    // Inactive vehicles are not chased for renewal.
    const { rows } = await db().query<{ expired: string; due_soon: string }>(
      `SELECT count(*) FILTER (WHERE ${INSURANCE_FILTERS.expired}) AS expired,
              count(*) FILTER (WHERE ${INSURANCE_FILTERS.due_soon}) AS due_soon
         FROM vehicles v WHERE v.branch_id = $1 AND v.status = 'active'`,
      [branchId],
    );
    const summary: InsuranceSummary = { expired: Number(rows[0]!.expired), dueSoon: Number(rows[0]!.due_soon) };
    res.json(summary);
  }),
);

vehiclesRouter.get(
  "/export",
  requirePermission("vehicles:export"),
  asyncHandler(async (req, res) => {
    const { params, where, orderBy } = buildList(req);
    const { rows } = await db().query<VehicleRow>(`SELECT ${COLS} ${FROM} ${where} ORDER BY ${orderBy} LIMIT ${EXPORT_LIMIT}`, params);
    await audit({ userId: req.user!.id, branchId: req.branchId ?? null, action: "export", entity: "vehicles", after: { rows: rows.length }, ip: clientIp(req) });
    sendCsv(
      res,
      "vehicles.csv",
      ["Vehicle No", "Registration No", "Category", "Manufacturer", "Model", "Wheels", "Type", "Condition", "Engine No", "Chassis No", "Customer No", "Customer", "Dealer", "Insurance Due", "Insurance Status", "Status"],
      rows.map((r) => [
        r.vehicle_no, r.registration_no, r.category, r.manufacturer, r.model, r.wheels, r.vehicle_type, r.condition, r.engine_no, r.chassis_no,
        r.customer_no, r.customer_name, r.dealer_name, r.insurance_due_date, insuranceStatus(r.insurance_days), r.status,
      ]),
    );
  }),
);

vehiclesRouter.get(
  "/:id",
  requirePermission("vehicles:view"),
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    const { rows } = await db().query<VehicleRow>(`SELECT ${COLS} ${FROM} WHERE v.id = $1 AND v.branch_id = $2`, [id, requireBranch(req)]);
    if (!rows[0]) throw new HttpError(404, "Not found");
    res.json({ vehicle: toDetail(rows[0]) });
  }),
);

const INSERT_COLS = (v: VehicleInput): [string, unknown][] => [
  ["category", v.category],
  ["manufacturer", v.manufacturer],
  ["model", v.model],
  ["wheels", v.wheels],
  ["vehicle_type", v.vehicleType],
  ["condition", v.condition],
  ["registration_no", v.registrationNo ?? null],
  ["engine_no", v.engineNo],
  ["chassis_no", v.chassisNo],
  ["insurance_due_date", v.insuranceDueDate ?? null],
  ["customer_id", v.customerId ?? null],
  ["dealer_id", v.dealerId ?? null],
  ["status", v.status],
];

async function loadDetail(client: pg.PoolClient, id: string, branchId: string, lock = false): Promise<VehicleRow | undefined> {
  const { rows } = await client.query<VehicleRow>(`SELECT ${COLS} ${FROM} WHERE v.id = $1 AND v.branch_id = $2${lock ? " FOR UPDATE OF v" : ""}`, [id, branchId]);
  return rows[0];
}

vehiclesRouter.post(
  "/",
  requirePermission("vehicles:create"),
  asyncHandler(async (req, res) => {
    const input = vehicleSchema.parse(req.body);
    const branchId = requireBranch(req);
    try {
      const created = await withTransaction(async (client) => {
        await assertLinks(client, input, branchId);
        const seq = await client.query<{ n: string }>("SELECT nextval('vehicle_no_seq') AS n");
        const vehicleNo = `V${seq.rows[0]!.n.padStart(6, "0")}`;
        const cols: [string, unknown][] = [["branch_id", branchId], ["vehicle_no", vehicleNo], ["created_by", req.user!.id], ...INSERT_COLS(input)];
        const ins = await client.query<{ id: string }>(
          `INSERT INTO vehicles (${cols.map((c) => c[0]).join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
          cols.map((c) => c[1]),
        );
        const row = (await loadDetail(client, ins.rows[0]!.id, branchId))!;
        await audit({ userId: req.user!.id, branchId, action: "create", entity: "vehicle", entityId: row.id, after: toDetail(row), ip: clientIp(req) }, client);
        return row;
      });
      res.status(201).json({ id: created.id, vehicleNo: created.vehicle_no });
    } catch (e) {
      rethrowDuplicate(e);
    }
  }),
);

vehiclesRouter.put(
  "/:id",
  requirePermission("vehicles:edit"),
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    const input = vehicleSchema.parse(req.body);
    const branchId = requireBranch(req);
    try {
      await withTransaction(async (client) => {
        const before = await loadDetail(client, id, branchId, true);
        if (!before) throw new HttpError(404, "Not found");
        await assertLinks(client, input, branchId);
        if ((input.customerId ?? null) !== before.customer_id) {
          const open = await client.query("SELECT 1 FROM finance_accounts WHERE vehicle_id = $1 AND status <> 'closed'", [id]);
          if (open.rows[0]) throw new HttpError(400, "This vehicle has an open finance account, so its customer cannot be changed", { field: "customerId" });
        }
        const cols = INSERT_COLS(input);
        await client.query(
          `UPDATE vehicles SET ${cols.map(([c], i) => `${c} = $${i + 1}`).join(", ")}, updated_at = now() WHERE id = $${cols.length + 1} AND branch_id = $${cols.length + 2}`,
          [...cols.map((c) => c[1]), id, branchId],
        );
        const after = (await loadDetail(client, id, branchId))!;
        await audit({ userId: req.user!.id, branchId, action: "update", entity: "vehicle", entityId: id, before: toDetail(before), after: toDetail(after), ip: clientIp(req) }, client);
      });
      res.status(204).end();
    } catch (e) {
      rethrowDuplicate(e);
    }
  }),
);

vehiclesRouter.delete(
  "/:id",
  requirePermission("vehicles:delete"),
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    const branchId = requireBranch(req);
    await withTransaction(async (client) => {
      const before = await loadDetail(client, id, branchId, true);
      if (!before) throw new HttpError(404, "Not found");
      // Finance accounts will reference vehicles without cascade, so a financed vehicle cannot be deleted.
      await client.query("DELETE FROM vehicles WHERE id = $1 AND branch_id = $2", [id, branchId]);
      await audit({ userId: req.user!.id, branchId, action: "delete", entity: "vehicle", entityId: id, before: toDetail(before), ip: clientIp(req) }, client);
    });
    res.status(204).end();
  }),
);
