import { Router } from "express";
import { companySettingsSchema, type CompanySettings, type SystemInfo } from "@vfe/shared";
import { config } from "../../config.js";
import { db, withTransaction } from "../../db/pool.js";
import { asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent, requirePermission } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";

export const settingsRouter = Router();
settingsRouter.use(authenticate, requirePasswordCurrent);

export async function loadCompany(): Promise<CompanySettings> {
  const { rows } = await db().query("SELECT company_name, address, phone, email, receipt_footer FROM company_settings WHERE id");
  const r = rows[0]!;
  return { companyName: r.company_name, address: r.address, phone: r.phone, email: r.email, receiptFooter: r.receipt_footer };
}

/** Every signed-in user needs the company name (sidebar, printed documents), so reading is open; changing it is not. */
settingsRouter.get("/company", asyncHandler(async (_req, res) => {
  res.json({ company: await loadCompany() });
}));

settingsRouter.put("/company", requirePermission("settings:edit"), asyncHandler(async (req, res) => {
  const input = companySettingsSchema.parse(req.body);
  const before = await loadCompany();
  await withTransaction(async (client) => {
    await client.query(
      "UPDATE company_settings SET company_name = $1, address = $2, phone = $3, email = $4, receipt_footer = $5, updated_by = $6, updated_at = now() WHERE id",
      [input.companyName, input.address, input.phone, input.email, input.receiptFooter, req.user!.id],
    );
    await audit({ userId: req.user!.id, action: "settings_updated", entity: "company_settings", before, after: input, ip: clientIp(req) }, client);
  });
  res.json({ company: await loadCompany() });
}));

settingsRouter.get("/system", requirePermission("settings:view"), asyncHandler(async (_req, res) => {
  const one = async <T,>(sql: string): Promise<T> => (await db().query(sql)).rows[0] as T;
  const [ver, size, mig, c, last] = await Promise.all([
    one<{ v: string }>("SELECT version() AS v"),
    one<{ s: string }>("SELECT pg_database_size(current_database()) AS s"),
    one<{ n: string; latest: string | null }>("SELECT count(*) AS n, max(name) AS latest FROM schema_migrations"),
    one<Record<string, string>>(`SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM users WHERE is_active) AS active_users, (SELECT count(*) FROM branches) AS branches,
      (SELECT count(*) FROM customers) AS customers, (SELECT count(*) FROM finance_accounts) AS accounts, (SELECT count(*) FROM receipts) AS receipts,
      (SELECT count(*) FROM vouchers) AS vouchers, (SELECT count(*) FROM audit_logs) AS audit`),
    one<{ at: Date | null }>("SELECT max(at) AS at FROM audit_logs"),
  ]);
  const info: SystemInfo = {
    appVersion: process.env.npm_package_version ?? "0.1.0",
    nodeVersion: process.version,
    uptimeSeconds: Math.round(process.uptime()),
    database: { version: ver.v.split(" on ")[0] ?? ver.v, sizeBytes: Number(size.s), migrations: Number(mig.n), latestMigration: mig.latest },
    sessionHours: config().SESSION_TTL_HOURS,
    counts: { users: Number(c.users), activeUsers: Number(c.active_users), branches: Number(c.branches), customers: Number(c.customers), financeAccounts: Number(c.accounts), receipts: Number(c.receipts), vouchers: Number(c.vouchers), auditEntries: Number(c.audit) },
    lastAuditAt: last.at ? last.at.toISOString() : null,
  };
  res.json(info);
}));
