import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import type { Role, SessionUser } from "@vfe/shared";
import { config } from "../config.js";
import { db } from "../db/pool.js";

export const SESSION_COOKIE = "vfe_session";

/** SQL condition for a session that is still usable: not revoked, not past its lifetime, not idle for too long. */
export const sessionLive = (alias: string, idleParam: string): string =>
  `${alias}.revoked_at IS NULL AND ${alias}.expires_at > now() AND ${alias}.last_seen_at > now() - (${idleParam}::int * interval '1 minute')`;

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export async function createSession(
  userId: string,
  meta: { ip?: string | undefined; userAgent?: string | undefined },
  client: pg.Pool | pg.PoolClient = db(),
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + config().SESSION_TTL_HOURS * 3_600_000);
  await client.query(
    "INSERT INTO sessions (user_id, token_hash, ip, user_agent, expires_at) VALUES ($1, $2, $3, $4, $5)",
    [userId, hashToken(token), meta.ip ?? null, meta.userAgent?.slice(0, 300) ?? null, expiresAt],
  );
  return { token, expiresAt };
}

export async function revokeSession(token: string): Promise<void> {
  await db().query("UPDATE sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [hashToken(token)]);
}

export async function revokeAllSessions(userId: string, exceptToken?: string): Promise<void> {
  await db().query(
    "UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND ($2::text IS NULL OR token_hash <> $2)",
    [userId, exceptToken ? hashToken(exceptToken) : null],
  );
}

interface SessionRow {
  id: string;
  username: string;
  full_name: string;
  role: Role;
  must_change_password: boolean;
  totp_enabled: boolean;
}

export async function loadSessionUser(token: string): Promise<SessionUser | null> {
  const { rows } = await db().query<SessionRow>(
    `SELECT u.id, u.username, u.full_name, u.role, u.must_change_password, u.totp_enabled
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND ${sessionLive("s", "$2")} AND u.is_active`,
    [hashToken(token), config().SESSION_IDLE_MINUTES],
  );
  const row = rows[0];
  if (!row) return null;
  // Record activity, at most once a minute, so the idle clock restarts without a write on every request.
  await db().query("UPDATE sessions SET last_seen_at = now() WHERE token_hash = $1 AND last_seen_at < now() - interval '1 minute'", [hashToken(token)]);

  const branches = await db().query<{ id: string; name: string }>(
    `SELECT b.id, b.name FROM branches b
      WHERE b.status = 'active'
        AND ($2::boolean OR b.id IN (SELECT branch_id FROM user_branches WHERE user_id = $1))
      ORDER BY b.name`,
    [row.id, row.role === "super_admin" || row.role === "company_admin"],
  );

  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    role: row.role,
    branches: branches.rows,
    mustChangePassword: row.must_change_password,
    twoFactorEnabled: row.totp_enabled,
  };
}
