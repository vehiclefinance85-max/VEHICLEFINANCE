import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { config } from "../config.js";

// Sensitive identifiers (Aadhaar, PAN, other ID numbers) are encrypted at rest with AES-256-GCM.
// A separate HMAC key produces a deterministic "blind index" so duplicates can be found without decrypting.
// Both keys are derived from FIELD_ENCRYPTION_KEY with HKDF, so one secret is managed, but the keys differ.

const VERSION = "v1";

function keys(): { enc: Buffer; mac: Buffer } {
  const secret = config().FIELD_ENCRYPTION_KEY;
  if (!secret) throw new Error("FIELD_ENCRYPTION_KEY is not set");
  const root = Buffer.from(secret, "base64");
  if (root.length < 32) throw new Error("FIELD_ENCRYPTION_KEY must decode to at least 32 bytes (use: openssl rand -base64 32)");
  const derive = (info: string) => Buffer.from(hkdfSync("sha256", root, Buffer.alloc(0), info, 32));
  return { enc: derive("vfe-field-encryption"), mac: derive("vfe-blind-index") };
}

/** Call at startup so a missing or short key stops the server instead of failing on the first customer save. */
export function assertCryptoReady(): void {
  keys();
}

/** Output format: v1.<iv>.<tag>.<ciphertext>, all base64url. A fresh random IV is used for every call. */
export function encryptField(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keys().enc, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

export function decryptField(payload: string): string {
  const [version, iv, tag, data] = payload.split(".");
  if (version !== VERSION || !iv || !tag || !data) throw new Error("Unsupported encrypted field format");
  const decipher = createDecipheriv("aes-256-gcm", keys().enc, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}

/** Deterministic keyed hash for equality lookups. The kind is mixed in so an Aadhaar can never collide with a PAN. */
export function blindIndex(kind: string, value: string): string {
  return createHmac("sha256", keys().mac).update(`${kind}:${value}`).digest("hex");
}

export const last4 = (value: string): string => value.slice(-4);
