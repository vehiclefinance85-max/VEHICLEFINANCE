import type pg from "pg";
import { db } from "../db/pool.js";

export interface AuditEntry {
  userId?: string | null;
  branchId?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | undefined;
}

/** Pass a transaction client so the audit row commits or rolls back with the change it describes. */
export async function audit(entry: AuditEntry, client: pg.Pool | pg.PoolClient = db()): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs (user_id, branch_id, action, entity, entity_id, before_data, after_data, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      entry.userId ?? null,
      entry.branchId ?? null,
      entry.action,
      entry.entity,
      entry.entityId ?? null,
      entry.before === undefined ? null : JSON.stringify(entry.before),
      entry.after === undefined ? null : JSON.stringify(entry.after),
      entry.ip ?? null,
    ],
  );
}
