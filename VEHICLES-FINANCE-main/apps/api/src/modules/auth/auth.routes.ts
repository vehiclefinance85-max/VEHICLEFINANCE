import { Router } from "express";
import rateLimit from "express-rate-limit";
import { createHash, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { changePasswordSchema, loginSchema, twoFactorLoginSchema } from "@vfe/shared";
import { config } from "../../config.js";
import { db, withTransaction } from "../../db/pool.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";
import { decryptField } from "../../security/crypto.js";
import { hashPassword, verifyPassword } from "../../security/password.js";
import { hashBackupCode, looksLikeBackupCode, verifyTotp } from "../../security/totp.js";
import { SESSION_COOKIE, createSession, loadSessionUser, revokeAllSessions, revokeSession } from "../../security/session.js";

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

// Same message for unknown user, wrong password and locked account, so usernames cannot be probed.
const BAD_LOGIN = "Incorrect username or password";

const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
const codeLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
const CHALLENGE_MINUTES = 5;
const MAX_CODE_ATTEMPTS = 5;
const BAD_CODE = "That code is not correct";
const sha = (t: string): string => createHash("sha256").update(t).digest("hex");

async function startSession(req: Request, res: Response, userId: string, detail?: Record<string, unknown>): Promise<void> {
  await db().query("UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = $1", [userId]);
  const { token, expiresAt } = await createSession(userId, { ip: clientIp(req), userAgent: req.header("user-agent") });
  await audit({ userId, action: "login", entity: "user", entityId: userId, after: detail, ip: clientIp(req) });
  res.cookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: "strict", secure: config().NODE_ENV === "production", expires: expiresAt, path: "/" });
  res.json({ user: await loadSessionUser(token) });
}

export const authRouter = Router();

authRouter.post(
  "/login",
  loginLimiter,
  asyncHandler(async (req, res) => {
    const { username, password } = loginSchema.parse(req.body);
    const { rows } = await db().query<{
      id: string;
      password_hash: string;
      is_active: boolean;
      failed_attempts: number;
      locked_until: Date | null;
      totp_enabled: boolean;
    }>("SELECT id, password_hash, is_active, failed_attempts, locked_until, totp_enabled FROM users WHERE lower(username) = lower($1)", [username]);
    const row = rows[0];

    if (!row || !row.is_active) {
      await audit({ action: "login_failed", entity: "user", entityId: username.slice(0, 50), ip: clientIp(req) });
      throw new HttpError(401, BAD_LOGIN);
    }
    if (row.locked_until && row.locked_until > new Date()) {
      await audit({ userId: row.id, action: "login_blocked_locked", entity: "user", entityId: row.id, ip: clientIp(req) });
      throw new HttpError(401, BAD_LOGIN);
    }

    const ok = await verifyPassword(row.password_hash, password);
    if (!ok) {
      // Increment atomically in SQL so concurrent guesses cannot overwrite each other's count.
      await db().query(
        `UPDATE users
            SET failed_attempts = failed_attempts + 1,
                locked_until = CASE WHEN failed_attempts + 1 >= $2::int THEN now() + make_interval(mins => $3::int) ELSE locked_until END
          WHERE id = $1`,
        [row.id, MAX_FAILED, LOCK_MINUTES],
      );
      await audit({ userId: row.id, action: "login_failed", entity: "user", entityId: row.id, ip: clientIp(req) });
      throw new HttpError(401, BAD_LOGIN);
    }

    if (row.totp_enabled) {
      // Password is right, but no session yet: hand back a short-lived challenge to be answered with a code. The failed-attempt count
      // is not cleared until the second step succeeds, so guessing codes cannot be mixed with correct passwords to avoid the lock.
      const token = randomBytes(32).toString("base64url");
      await db().query("DELETE FROM login_challenges WHERE user_id = $1 OR expires_at < now()", [row.id]);
      await db().query("INSERT INTO login_challenges (token_hash, user_id, ip, expires_at) VALUES ($1,$2,$3, now() + make_interval(mins => $4::int))", [sha(token), row.id, clientIp(req) ?? null, CHALLENGE_MINUTES]);
      await audit({ userId: row.id, action: "login_password_ok_code_pending", entity: "user", entityId: row.id, ip: clientIp(req) });
      res.json({ twoFactorRequired: true, challenge: token });
      return;
    }
    await startSession(req, res, row.id);
  }),
);

authRouter.post(
  "/login/2fa",
  codeLimiter,
  asyncHandler(async (req, res) => {
    const { challenge, code } = twoFactorLoginSchema.parse(req.body);
    const ch = (await db().query<{ id: string; user_id: string; attempts: number }>(
      "SELECT id, user_id, attempts FROM login_challenges WHERE token_hash = $1 AND expires_at > now()", [sha(challenge)])).rows[0];
    if (!ch || ch.attempts >= MAX_CODE_ATTEMPTS) throw new HttpError(401, "This sign-in has expired. Enter your username and password again.");
    const u = (await db().query<{ id: string; is_active: boolean; locked_until: Date | null; totp_secret_enc: string | null; totp_enabled: boolean; totp_last_step: string | null }>(
      "SELECT id, is_active, locked_until, totp_secret_enc, totp_enabled, totp_last_step FROM users WHERE id = $1", [ch.user_id])).rows[0];
    if (!u || !u.is_active || !u.totp_enabled || !u.totp_secret_enc || (u.locked_until && u.locked_until > new Date()))
      throw new HttpError(401, "This sign-in has expired. Enter your username and password again.");

    let ok = false, usedBackup = false, step: number | null = null;
    if (looksLikeBackupCode(code) && !/^\d{6}$/.test(code)) {
      // Atomic: the UPDATE only succeeds for an unused code, so two simultaneous requests cannot both spend it.
      const r = await db().query("UPDATE user_backup_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL", [u.id, hashBackupCode(code)]);
      ok = r.rowCount === 1; usedBackup = ok;
    } else {
      step = verifyTotp(decryptField(u.totp_secret_enc), code, u.totp_last_step === null ? null : Number(u.totp_last_step));
      if (step !== null) {
        // Atomic replay guard: only a step later than the last accepted one advances it.
        const r = await db().query("UPDATE users SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)", [u.id, step]);
        ok = r.rowCount === 1;
      }
    }
    if (!ok) {
      await db().query("UPDATE login_challenges SET attempts = attempts + 1 WHERE id = $1", [ch.id]);
      await db().query(
        `UPDATE users SET failed_attempts = failed_attempts + 1,
                locked_until = CASE WHEN failed_attempts + 1 >= $2::int THEN now() + make_interval(mins => $3::int) ELSE locked_until END WHERE id = $1`,
        [u.id, MAX_FAILED, LOCK_MINUTES]);
      await audit({ userId: u.id, action: "login_code_failed", entity: "user", entityId: u.id, ip: clientIp(req) });
      throw new HttpError(401, BAD_CODE);
    }
    await db().query("DELETE FROM login_challenges WHERE id = $1", [ch.id]);
    if (usedBackup) await audit({ userId: u.id, action: "login_backup_code_used", entity: "user", entityId: u.id, ip: clientIp(req) });
    await startSession(req, res, u.id, { twoFactor: usedBackup ? "backup_code" : "totp" });
  }),
);

authRouter.post(
  "/logout",
  authenticate,
  asyncHandler(async (req, res) => {
    await revokeSession(req.sessionToken!);
    await audit({ userId: req.user!.id, action: "logout", entity: "user", entityId: req.user!.id, ip: clientIp(req) });
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    res.status(204).end();
  }),
);

authRouter.get("/me", authenticate, (req, res) => {
  res.json({ user: req.user });
});

authRouter.post(
  "/change-password",
  authenticate,
  asyncHandler(async (req, res) => {
    const input = changePasswordSchema.parse(req.body);
    const user = req.user!;

    const { rows } = await db().query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = $1", [user.id]);
    if (!rows[0] || !(await verifyPassword(rows[0].password_hash, input.currentPassword))) {
      throw new HttpError(400, "Your current password is incorrect");
    }
    if (input.currentPassword === input.newPassword) {
      throw new HttpError(400, "Choose a password different from the current one");
    }

    const hash = await hashPassword(input.newPassword);
    await withTransaction(async (client) => {
      await client.query("UPDATE users SET password_hash = $2, must_change_password = false, updated_at = now() WHERE id = $1", [
        user.id,
        hash,
      ]);
      await audit({ userId: user.id, action: "password_changed", entity: "user", entityId: user.id, ip: clientIp(req) }, client);
    });
    // Sign out every other device.
    await revokeAllSessions(user.id, req.sessionToken);
    res.status(204).end();
  }),
);
