import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/* Time-based one-time passwords (RFC 6238, HMAC-SHA1, 6 digits, 30-second steps) so any authenticator app works. */

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const STEP_SECONDS = 30;
export const DIGITS = 6;
/** Codes from one step either side of now are accepted, to forgive a slightly wrong phone clock. */
export const WINDOW = 1;

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of s.replace(/[\s=-]/g, "").toUpperCase()) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("Invalid base32");
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const newSecret = (): string => base32Encode(randomBytes(20));

export function hotp(secret: Buffer, counter: number, digits = DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", secret).update(msg).digest();
  const o = h[h.length - 1]! & 15;
  const bin = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export const stepAt = (ms: number): number => Math.floor(ms / 1000 / STEP_SECONDS);

/** The matching time step, or null. `lastStep` makes a code single-use: only a later step than the last accepted one passes. */
export function verifyTotp(secretB32: string, code: string, lastStep: number | null, nowMs = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const secret = base32Decode(secretB32);
  const now = stepAt(nowMs);
  let hit: number | null = null;
  for (let s = now - WINDOW; s <= now + WINDOW; s++) {
    const want = Buffer.from(hotp(secret, s)), got = Buffer.from(code);
    if (timingSafeEqual(want, got) && (lastStep === null || s > lastStep)) hit = s;   // no early exit: constant work per attempt
  }
  return hit;
}

export const otpauthUri = (issuer: string, account: string, secretB32: string): string =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;

/* ---- backup codes: ten random 10-character codes, shown once, stored only as hashes ---- */
const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";   // no look-alikes (i, l, o, 0, 1)
export const BACKUP_CODE_COUNT = 10;
export const normalizeBackupCode = (s: string): string => s.toLowerCase().replace(/[\s-]/g, "");
export const looksLikeBackupCode = (s: string): boolean => /^[abcdefghjkmnpqrstuvwxyz23456789]{10}$/.test(normalizeBackupCode(s));
export const hashBackupCode = (s: string): string => createHash("sha256").update("vfe-backup:" + normalizeBackupCode(s)).digest("hex");
export function newBackupCodes(): string[] {
  return Array.from({ length: BACKUP_CODE_COUNT }, () => {
    const c = Array.from({ length: 10 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
    return `${c.slice(0, 5)}-${c.slice(5)}`;
  });
}
