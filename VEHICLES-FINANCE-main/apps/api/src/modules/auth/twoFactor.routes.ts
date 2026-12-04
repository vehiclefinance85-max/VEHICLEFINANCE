import { Router } from "express";
import rateLimit from "express-rate-limit";
import { twoFactorCodeSchema, twoFactorConfirmSchema, twoFactorSetupSchema, type TwoFactorSetup, type TwoFactorStatus } from "@vfe/shared";
import { db, withTransaction } from "../../db/pool.js";
import { HttpError, asyncHandler } from "../../http/errors.js";
import { authenticate, clientIp, requirePasswordCurrent } from "../../http/middleware.js";
import { audit } from "../../security/audit.js";
import { decryptField, encryptField } from "../../security/crypto.js";
import { verifyPassword } from "../../security/password.js";
import { revokeAllSessions } from "../../security/session.js";
import { hashBackupCode, looksLikeBackupCode, newBackupCodes, newSecret, otpauthUri, verifyTotp } from "../../security/totp.js";

const ISSUER = "Vehicle Finance ERP";
// These all check a password or a code, so they are throttled like sign-in.
const limiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });

export const twoFactorRouter = Router();
twoFactorRouter.use(authenticate, requirePasswordCurrent);

interface Row { password_hash: string; totp_enabled: boolean; totp_secret_enc: string | null; totp_last_step: string | null }
const load = async (id: string): Promise<Row> =>
  (await db().query<Row>("SELECT password_hash, totp_enabled, totp_secret_enc, totp_last_step FROM users WHERE id = $1", [id])).rows[0]!;

/** A current authenticator code or an unused backup code. A backup code is spent by this call. */
async function spendCode(userId: string, row: Row, code: string): Promise<boolean> {
  if (looksLikeBackupCode(code) && !/^\d{6}$/.test(code)) {
    return (await db().query("UPDATE user_backup_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL", [userId, hashBackupCode(code)])).rowCount === 1;
  }
  if (!row.totp_secret_enc) return false;
  const step = verifyTotp(decryptField(row.totp_secret_enc), code, row.totp_last_step === null ? null : Number(row.totp_last_step));
  if (step === null) return false;
  return (await db().query("UPDATE users SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)", [userId, step])).rowCount === 1;
}

twoFactorRouter.get("/2fa", asyncHandler(async (req, res) => {
  const r = (await db().query<{ totp_enabled: boolean; totp_enabled_at: Date | null; left: string }>(
    `SELECT u.totp_enabled, u.totp_enabled_at, (SELECT count(*) FROM user_backup_codes c WHERE c.user_id = u.id AND c.used_at IS NULL) AS left FROM users u WHERE u.id = $1`, [req.user!.id])).rows[0]!;
  const out: TwoFactorStatus = { enabled: r.totp_enabled, enabledAt: r.totp_enabled_at ? r.totp_enabled_at.toISOString() : null, backupCodesRemaining: Number(r.left) };
  res.json(out);
}));

/** Step 1: a new secret is generated and kept (encrypted) but not yet required. Nothing changes at sign-in until step 2 succeeds. */
twoFactorRouter.post("/2fa/setup", limiter, asyncHandler(async (req, res) => {
  const { password } = twoFactorSetupSchema.parse(req.body);
  const row = await load(req.user!.id);
  if (!(await verifyPassword(row.password_hash, password))) throw new HttpError(400, "Your password is incorrect", { field: "password" });
  if (row.totp_enabled) throw new HttpError(409, "Two-step verification is already turned on");
  const secret = newSecret();
  await db().query("UPDATE users SET totp_secret_enc = $2, updated_at = now() WHERE id = $1", [req.user!.id, encryptField(secret)]);
  const out: TwoFactorSetup = { secret, otpauthUri: otpauthUri(ISSUER, req.user!.username, secret) };
  res.json(out);
}));

/** Step 2: a code from the app proves it was set up correctly. Only then is it required, and the backup codes are shown once. */
twoFactorRouter.post("/2fa/enable", limiter, asyncHandler(async (req, res) => {
  const { code } = twoFactorCodeSchema.parse(req.body);
  const row = await load(req.user!.id);
  if (row.totp_enabled) throw new HttpError(409, "Two-step verification is already turned on");
  if (!row.totp_secret_enc) throw new HttpError(409, "Start setup first");
  const step = verifyTotp(decryptField(row.totp_secret_enc), code, null);
  if (step === null) throw new HttpError(400, "That code is not correct. Check your phone's clock and try the next code.", { field: "code" });
  const codes = newBackupCodes();
  await withTransaction(async (client) => {
    await client.query("UPDATE users SET totp_enabled = true, totp_enabled_at = now(), totp_last_step = $2, updated_at = now() WHERE id = $1", [req.user!.id, step]);
    await client.query("DELETE FROM user_backup_codes WHERE user_id = $1", [req.user!.id]);
    for (const c of codes) await client.query("INSERT INTO user_backup_codes (user_id, code_hash) VALUES ($1,$2)", [req.user!.id, hashBackupCode(c)]);
    await audit({ userId: req.user!.id, action: "two_factor_enabled", entity: "user", entityId: req.user!.id, ip: clientIp(req) }, client);
  });
  await revokeAllSessions(req.user!.id, req.sessionToken);   // other devices must now sign in with the second step
  res.json({ backupCodes: codes });
}));

twoFactorRouter.post("/2fa/disable", limiter, asyncHandler(async (req, res) => {
  const { password, code } = twoFactorConfirmSchema.parse(req.body);
  const row = await load(req.user!.id);
  if (!row.totp_enabled) throw new HttpError(409, "Two-step verification is not turned on");
  if (!(await verifyPassword(row.password_hash, password))) throw new HttpError(400, "Your password is incorrect", { field: "password" });
  if (!(await spendCode(req.user!.id, row, code))) throw new HttpError(400, "That code is not correct", { field: "code" });
  await withTransaction(async (client) => {
    await client.query("UPDATE users SET totp_secret_enc = NULL, totp_enabled = false, totp_enabled_at = NULL, totp_last_step = NULL, updated_at = now() WHERE id = $1", [req.user!.id]);
    await client.query("DELETE FROM user_backup_codes WHERE user_id = $1", [req.user!.id]);
    await audit({ userId: req.user!.id, action: "two_factor_disabled", entity: "user", entityId: req.user!.id, ip: clientIp(req) }, client);
  });
  res.status(204).end();
}));

/** New backup codes replace every old one. */
twoFactorRouter.post("/2fa/backup-codes", limiter, asyncHandler(async (req, res) => {
  const { password, code } = twoFactorConfirmSchema.parse(req.body);
  const row = await load(req.user!.id);
  if (!row.totp_enabled) throw new HttpError(409, "Two-step verification is not turned on");
  if (!(await verifyPassword(row.password_hash, password))) throw new HttpError(400, "Your password is incorrect", { field: "password" });
  if (!(await spendCode(req.user!.id, row, code))) throw new HttpError(400, "That code is not correct", { field: "code" });
  const codes = newBackupCodes();
  await withTransaction(async (client) => {
    await client.query("DELETE FROM user_backup_codes WHERE user_id = $1", [req.user!.id]);
    for (const c of codes) await client.query("INSERT INTO user_backup_codes (user_id, code_hash) VALUES ($1,$2)", [req.user!.id, hashBackupCode(c)]);
    await audit({ userId: req.user!.id, action: "two_factor_backup_codes_reissued", entity: "user", entityId: req.user!.id, ip: clientIp(req) }, client);
  });
  res.json({ backupCodes: codes });
}));
