import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, hashBackupCode, hotp, looksLikeBackupCode, newBackupCodes, newSecret, normalizeBackupCode, otpauthUri, stepAt, verifyTotp } from "./totp.js";

// RFC 6238 appendix B test secret (ASCII "12345678901234567890"); the 6-digit codes are the last six digits of the published 8-digit ones.
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("TOTP", () => {
  it("matches the RFC 6238 test vectors", () => {
    const secret = base32Decode(RFC_SECRET);
    for (const [t, code] of [[59, "287082"], [1111111109, "081804"], [1111111111, "050471"], [1234567890, "005924"], [2000000000, "279037"]] as const)
      expect(hotp(secret, stepAt(t * 1000))).toBe(code);
  });
  it("base32 round-trips", () => {
    for (let i = 0; i < 20; i++) { const s = newSecret(); expect(base32Encode(base32Decode(s))).toBe(s); expect(s).toHaveLength(32); }
  });
  it("accepts the current step and one either side, nothing further", () => {
    const secret = base32Decode(RFC_SECRET), now = 1_700_000_000_000, s = stepAt(now);
    expect(verifyTotp(RFC_SECRET, hotp(secret, s), null, now)).toBe(s);
    expect(verifyTotp(RFC_SECRET, hotp(secret, s - 1), null, now)).toBe(s - 1);
    expect(verifyTotp(RFC_SECRET, hotp(secret, s + 1), null, now)).toBe(s + 1);
    expect(verifyTotp(RFC_SECRET, hotp(secret, s - 2), null, now)).toBeNull();
    expect(verifyTotp(RFC_SECRET, hotp(secret, s + 2), null, now)).toBeNull();
  });
  it("a code cannot be used twice, or after a later one", () => {
    const secret = base32Decode(RFC_SECRET), now = 1_700_000_000_000, s = stepAt(now);
    const code = hotp(secret, s);
    expect(verifyTotp(RFC_SECRET, code, s, now)).toBeNull();
    expect(verifyTotp(RFC_SECRET, hotp(secret, s - 1), s, now)).toBeNull();
    expect(verifyTotp(RFC_SECRET, hotp(secret, s + 1), s, now)).toBe(s + 1);
  });
  it("rejects anything that is not six digits", () => {
    for (const bad of ["", "12345", "1234567", "abcdef", "12 345", "０００００１"]) expect(verifyTotp(RFC_SECRET, bad, null)).toBeNull();
  });
  it("builds an authenticator link", () => {
    const u = otpauthUri("Vehicle Finance ERP", "ravi k", "ABC234");
    expect(u).toBe("otpauth://totp/Vehicle%20Finance%20ERP:ravi%20k?secret=ABC234&issuer=Vehicle%20Finance%20ERP&algorithm=SHA1&digits=6&period=30");
  });
});

describe("backup codes", () => {
  it("makes ten distinct, well-formed codes", () => {
    const c = newBackupCodes();
    expect(c).toHaveLength(10);
    expect(new Set(c).size).toBe(10);
    for (const x of c) { expect(x).toMatch(/^[a-z0-9]{5}-[a-z0-9]{5}$/); expect(looksLikeBackupCode(x)).toBe(true); }
  });
  it("ignores case, dashes and spaces when hashing, and never confuses a TOTP code for one", () => {
    expect(hashBackupCode("ABCDE-23456")).toBe(hashBackupCode("abcde 23456"));
    expect(normalizeBackupCode("ABCDE-23456")).toBe("abcde23456");
    expect(looksLikeBackupCode("123456")).toBe(false);
    expect(hashBackupCode("abcde23456")).not.toBe("abcde23456");
  });
});
