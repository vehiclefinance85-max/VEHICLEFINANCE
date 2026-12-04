import { Router, type Request } from "express";
import { z } from "zod";
import { GLOBAL_BRANCH_ROLES, canManageRole, createUserSchema, resetPasswordSchema, updateUserSchema, type AdminUserRow, type Role, type SessionRow } from "@vfe/shared";
import { db, withTransaction } from "../../db/pool.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent, requirePermission } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";
import { hashPassword } from "../../security/password.js";
import { config } from "../../config.js";
import { hashToken, revokeAllSessions, sessionLive } from "../../security/session.js";

export const usersRouter = Router();
usersRouter.use(authenticate, requirePasswordCurrent);

const idParam = z.string().uuid();
const parseId = (raw: unknown): string => {
  const r = idParam.safeParse(raw);
  if (!r.success) throw new HttpError(404, "User not found");
  return r.data;
};

interface Target { id: string; username: string; full_name: string; email: string | null; role: Role; is_active: boolean }
async function loadTarget(id: string, client = db()): Promise<Target> {
  const { rows } = await client.query<Target>("SELECT id, username, full_name, email, role, is_active FROM users WHERE id = $1", [id]);
  if (!rows[0]) throw new HttpError(404, "User not found");
  return rows[0];
}
/** Branch-limited actors may only touch users who share one of their branches. */
async function assertVisible(req: Request, targetId: string): Promise<void> {
  const actor = req.user!;
  if (GLOBAL_BRANCH_ROLES.has(actor.role)) return;
  const { rows } = await db().query("SELECT 1 FROM user_branches WHERE user_id = $1 AND branch_id = ANY($2::uuid[]) LIMIT 1", [targetId, actor.branches.map((b) => b.id)]);
  if (!rows[0]) throw new HttpError(404, "User not found");
}
function assertManage(req: Request, targetRole: Role): void {
  if (!canManageRole(req.user!.role, targetRole)) throw new HttpError(403, "Only a Super Admin can manage administrators");
}
/** The system must always keep at least one active Super Admin. */
async function assertNotLastSuperAdmin(target: Target, client = db()): Promise<void> {
  if (target.role !== "super_admin" || !target.is_active) return;
  const { rows } = await client.query<{ n: string }>("SELECT count(*) AS n FROM users WHERE role = 'super_admin' AND is_active AND id <> $1", [target.id]);
  if (Number(rows[0]!.n) === 0) throw new HttpError(400, "There must be at least one active Super Admin");
}

/* ------------------------------ my sessions (account settings) ------------------------------ */

usersRouter.get("/me/sessions", asyncHandler(async (req, res) => {
  const current = hashToken(req.sessionToken!);
  const { rows } = await db().query(
    `SELECT id, created_at, expires_at, ip, user_agent, (token_hash = $2) AS current
       FROM sessions s WHERE s.user_id = $1 AND ${sessionLive("s", "$3")} ORDER BY created_at DESC`,
    [req.user!.id, current, config().SESSION_IDLE_MINUTES],
  );
  const sessions: SessionRow[] = rows.map((r) => ({ id: r.id, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString(), ip: r.ip, userAgent: r.user_agent, current: r.current }));
  res.json({ sessions });
}));

usersRouter.post("/me/sessions/:sid/revoke", asyncHandler(async (req, res) => {
  const sid = z.string().uuid().safeParse(req.params.sid);
  if (!sid.success) throw new HttpError(404, "Session not found");
  const { rows } = await db().query<{ token_hash: string }>("SELECT token_hash FROM sessions WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL", [sid.data, req.user!.id]);
  if (!rows[0]) throw new HttpError(404, "Session not found");
  if (rows[0].token_hash === hashToken(req.sessionToken!)) throw new HttpError(400, "This is the session you are using. Use Sign out instead.");
  await db().query("UPDATE sessions SET revoked_at = now() WHERE id = $1", [sid.data]);
  await audit({ userId: req.user!.id, action: "session_revoked", entity: "user", entityId: req.user!.id, ip: clientIp(req) });
  res.status(204).end();
}));

usersRouter.post("/me/sessions/revoke-others", asyncHandler(async (req, res) => {
  await revokeAllSessions(req.user!.id, req.sessionToken);
  await audit({ userId: req.user!.id, action: "sessions_revoked", entity: "user", entityId: req.user!.id, after: { scope: "all other sessions" }, ip: clientIp(req) });
  res.status(204).end();
}));

/* ------------------------------ user administration ------------------------------ */

usersRouter.get("/", requirePermission("administration:view"), asyncHandler(async (req, res) => {
  const user = req.user!;
  const scoped = !GLOBAL_BRANCH_ROLES.has(user.role);
  const { rows } = await db().query(
    `SELECT u.id, u.username, u.full_name, u.email, u.role, u.is_active, u.must_change_password, u.locked_until, u.last_login_at, u.totp_enabled,
            COALESCE((SELECT json_agg(json_build_object('id', b.id, 'name', b.name) ORDER BY b.name) FROM user_branches ub JOIN branches b ON b.id = ub.branch_id WHERE ub.user_id = u.id), '[]'::json) AS branches,
            (SELECT count(*) FROM sessions s WHERE s.user_id = u.id AND ${sessionLive("s", "$3")}) AS active_sessions
       FROM users u
      WHERE ($2::boolean = false OR u.id IN (SELECT user_id FROM user_branches WHERE branch_id = ANY($1::uuid[])))
      ORDER BY u.full_name`,
    [user.branches.map((b) => b.id), scoped, config().SESSION_IDLE_MINUTES],
  );
  const users: AdminUserRow[] = rows.map((r) => ({
    id: r.id, username: r.username, fullName: r.full_name, email: r.email, role: r.role, twoFactorEnabled: r.totp_enabled, isActive: r.is_active, mustChangePassword: r.must_change_password,
    lockedUntil: r.locked_until && r.locked_until > new Date() ? r.locked_until.toISOString() : null,
    lastLoginAt: r.last_login_at ? r.last_login_at.toISOString() : null, branches: r.branches, activeSessions: Number(r.active_sessions),
  }));
  res.json({ users });
}));

usersRouter.post("/", requirePermission("administration:create"), asyncHandler(async (req, res) => {
  const input = createUserSchema.parse(req.body);
  const actor = req.user!;

  // Only a super admin may mint another super admin; company admins cannot escalate.
  if (input.role === "super_admin" && actor.role !== "super_admin") throw new HttpError(403, "Only a Super Admin can create a Super Admin");
  if (input.role === "company_admin" && actor.role !== "super_admin") throw new HttpError(403, "Only a Super Admin can create a Company Admin");

  // Actors can only assign branches they themselves can access.
  const allowed = new Set(actor.branches.map((b) => b.id));
  if (input.branchIds.some((id) => !allowed.has(id))) throw new HttpError(403, "You cannot assign a branch you do not have access to");
  if (!GLOBAL_BRANCH_ROLES.has(input.role) && input.branchIds.length === 0) throw new HttpError(400, "Assign at least one branch", { field: "branchIds" });

  const hash = await hashPassword(input.password);
  const created = await withTransaction(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO users (username, full_name, email, role, password_hash, must_change_password)
       VALUES ($1, $2, NULLIF($3, ''), $4, $5, true) RETURNING id`,
      [input.username, input.fullName, input.email ?? "", input.role, hash],
    );
    const id = rows[0]!.id;
    for (const branchId of input.branchIds) await client.query("INSERT INTO user_branches (user_id, branch_id) VALUES ($1, $2)", [id, branchId]);
    await audit({ userId: actor.id, action: "user_created", entity: "user", entityId: id, after: { username: input.username, role: input.role, branchIds: input.branchIds }, ip: clientIp(req) }, client);
    return id;
  });
  res.status(201).json({ id: created });
}));

usersRouter.patch("/:id", requirePermission("administration:edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const input = updateUserSchema.parse(req.body);
  const actor = req.user!;
  await assertVisible(req, id);
  const target = await loadTarget(id);
  assertManage(req, target.role);
  if (input.role !== target.role) {
    if (id === actor.id) throw new HttpError(400, "You cannot change your own role", { field: "role" });
    if ((input.role === "super_admin" || input.role === "company_admin") && actor.role !== "super_admin") throw new HttpError(403, "Only a Super Admin can grant an administrator role", { field: "role" });
    await assertNotLastSuperAdmin(target);
  }
  const allowed = new Set(actor.branches.map((b) => b.id));
  const branchIds = [...new Set(input.branchIds)];
  const before = await db().query<{ branch_id: string }>("SELECT branch_id FROM user_branches WHERE user_id = $1", [id]);
  const beforeIds = before.rows.map((r) => r.branch_id);
  // An actor may only add or remove branches they can access themselves; others stay as they are.
  const kept = beforeIds.filter((b) => !allowed.has(b));
  const requested = branchIds.filter((b) => allowed.has(b));
  if (branchIds.some((b) => !allowed.has(b) && !beforeIds.includes(b))) throw new HttpError(403, "You cannot assign a branch you do not have access to", { field: "branchIds" });
  const finalIds = [...new Set([...kept, ...requested])];
  if (!GLOBAL_BRANCH_ROLES.has(input.role) && finalIds.length === 0) throw new HttpError(400, "Assign at least one branch", { field: "branchIds" });

  const changedAccess = input.role !== target.role || [...finalIds].sort().join() !== [...beforeIds].sort().join();
  await withTransaction(async (client) => {
    await client.query("UPDATE users SET full_name = $2, email = NULLIF($3, ''), role = $4, updated_at = now() WHERE id = $1", [id, input.fullName, input.email ?? "", input.role]);
    await client.query("DELETE FROM user_branches WHERE user_id = $1", [id]);
    for (const b of finalIds) await client.query("INSERT INTO user_branches (user_id, branch_id) VALUES ($1, $2)", [id, b]);
    await audit({
      userId: actor.id, action: "user_updated", entity: "user", entityId: id,
      before: { fullName: target.full_name, email: target.email, role: target.role, branchIds: beforeIds },
      after: { fullName: input.fullName, email: input.email || null, role: input.role, branchIds: finalIds }, ip: clientIp(req),
    }, client);
  });
  // A change of role or branch takes effect at once: the user signs in again and gets the new access.
  if (changedAccess && id !== actor.id) await revokeAllSessions(id);
  res.json({ ok: true, signedOut: changedAccess && id !== actor.id });
}));

usersRouter.post("/:id/deactivate", requirePermission("administration:edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const actor = req.user!;
  if (id === actor.id) throw new HttpError(400, "You cannot deactivate your own account");
  await assertVisible(req, id);
  const target = await loadTarget(id);
  assertManage(req, target.role);
  if (!target.is_active) throw new HttpError(409, "This user is already inactive");
  await assertNotLastSuperAdmin(target);
  await withTransaction(async (client) => {
    await client.query("UPDATE users SET is_active = false, updated_at = now() WHERE id = $1", [id]);
    await audit({ userId: actor.id, action: "user_deactivated", entity: "user", entityId: id, ip: clientIp(req) }, client);
  });
  await revokeAllSessions(id);
  res.status(204).end();
}));

usersRouter.post("/:id/reactivate", requirePermission("administration:edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  await assertVisible(req, id);
  const target = await loadTarget(id);
  assertManage(req, target.role);
  if (target.is_active) throw new HttpError(409, "This user is already active");
  await withTransaction(async (client) => {
    await client.query("UPDATE users SET is_active = true, failed_attempts = 0, locked_until = NULL, updated_at = now() WHERE id = $1", [id]);
    await audit({ userId: req.user!.id, action: "user_reactivated", entity: "user", entityId: id, ip: clientIp(req) }, client);
  });
  res.status(204).end();
}));

usersRouter.post("/:id/unlock", requirePermission("administration:edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  await assertVisible(req, id);
  assertManage(req, (await loadTarget(id)).role);
  await withTransaction(async (client) => {
    await client.query("UPDATE users SET failed_attempts = 0, locked_until = NULL, updated_at = now() WHERE id = $1", [id]);
    await audit({ userId: req.user!.id, action: "user_unlocked", entity: "user", entityId: id, ip: clientIp(req) }, client);
  });
  res.status(204).end();
}));

usersRouter.post("/:id/reset-password", requirePermission("administration:edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const { password } = resetPasswordSchema.parse(req.body);
  if (id === req.user!.id) throw new HttpError(400, "Use Change Password for your own account");
  await assertVisible(req, id);
  assertManage(req, (await loadTarget(id)).role);
  const hash = await hashPassword(password);
  await withTransaction(async (client) => {
    await client.query("UPDATE users SET password_hash = $2, must_change_password = true, failed_attempts = 0, locked_until = NULL, updated_at = now() WHERE id = $1", [id, hash]);
    await audit({ userId: req.user!.id, action: "user_password_reset", entity: "user", entityId: id, ip: clientIp(req) }, client);
  });
  await revokeAllSessions(id);
  res.status(204).end();
}));

usersRouter.post("/:id/sessions/revoke", requirePermission("administration:edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (id === req.user!.id) throw new HttpError(400, "Use Sign out for your own session");
  await assertVisible(req, id);
  assertManage(req, (await loadTarget(id)).role);
  await revokeAllSessions(id);
  await audit({ userId: req.user!.id, action: "sessions_revoked", entity: "user", entityId: id, ip: clientIp(req) });
  res.status(204).end();
}));

/** For someone who has lost their phone and their backup codes. Their own password still works, but it must be changed at the next sign-in. */
usersRouter.post("/:id/two-factor/reset", requirePermission("administration:edit"), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (id === req.user!.id) throw new HttpError(400, "Turn off your own two-step verification from Account settings");
  await assertVisible(req, id);
  assertManage(req, (await loadTarget(id)).role);
  const was = await withTransaction(async (client) => {
    const r = await client.query<{ totp_enabled: boolean }>("SELECT totp_enabled FROM users WHERE id = $1 FOR UPDATE", [id]);
    if (!r.rows[0]?.totp_enabled) throw new HttpError(409, "Two-step verification is not turned on for this user");
    await client.query("UPDATE users SET totp_secret_enc = NULL, totp_enabled = false, totp_enabled_at = NULL, totp_last_step = NULL, must_change_password = true, updated_at = now() WHERE id = $1", [id]);
    await client.query("DELETE FROM user_backup_codes WHERE user_id = $1", [id]);
    await client.query("DELETE FROM login_challenges WHERE user_id = $1", [id]);
    await audit({ userId: req.user!.id, action: "two_factor_reset", entity: "user", entityId: id, ip: clientIp(req) }, client);
    return true;
  });
  await revokeAllSessions(id);
  res.json({ reset: was });
}));
