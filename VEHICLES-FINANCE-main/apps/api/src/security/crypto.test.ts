import { beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import {
  isValidAadhaar,
  isValidPan,
  maskAadhaar,
  verhoeffCheckDigit,
  verhoeffValid,
  customerCreateSchema,
  guarantorSchema,
  ageOn,
} from "@vfe/shared";

beforeAll(() => {
  process.env.DATABASE_URL = "postgres://unused";
  process.env.FIELD_ENCRYPTION_KEY = randomBytes(32).toString("base64");
});

const makeAadhaar = (payload11: string) => `${payload11}${verhoeffCheckDigit(payload11)}`;

describe("field encryption", () => {
  it("round-trips and never repeats ciphertext for the same value", async () => {
    const { encryptField, decryptField } = await import("./crypto.js");
    const a = encryptField("ABCDE1234F");
    const b = encryptField("ABCDE1234F");
    expect(a).not.toBe(b);
    expect(a).not.toContain("ABCDE1234F");
    expect(decryptField(a)).toBe("ABCDE1234F");
  });

  it("detects tampering", async () => {
    const { encryptField, decryptField } = await import("./crypto.js");
    const parts = encryptField("123456789012").split(".");
    const data = Buffer.from(parts[3]!, "base64url");
    data[0] = data[0]! ^ 1;
    parts[3] = data.toString("base64url");
    expect(() => decryptField(parts.join("."))).toThrow();
  });

  it("blind index is stable, keyed and separated by kind", async () => {
    const { blindIndex } = await import("./crypto.js");
    expect(blindIndex("pan", "ABCDE1234F")).toBe(blindIndex("pan", "ABCDE1234F"));
    expect(blindIndex("pan", "ABCDE1234F")).not.toBe(blindIndex("aadhaar", "ABCDE1234F"));
    expect(blindIndex("pan", "ABCDE1234F")).toHaveLength(64);
  });
});

describe("validators", () => {
  it("accepts a checksum-valid Aadhaar and rejects a changed digit", () => {
    const good = makeAadhaar("23456789012");
    expect(verhoeffValid(good)).toBe(true);
    expect(isValidAadhaar(good)).toBe(true);
    const bad = good.slice(0, 5) + String((Number(good[5]) + 1) % 10) + good.slice(6);
    expect(isValidAadhaar(bad)).toBe(false);
  });

  it("rejects Aadhaar starting with 0 or 1", () => {
    expect(isValidAadhaar(makeAadhaar("12345678901"))).toBe(false);
    expect(isValidAadhaar(makeAadhaar("02345678901"))).toBe(false);
  });

  it("validates PAN format", () => {
    expect(isValidPan("ABCDE1234F")).toBe(true);
    expect(isValidPan("ABCDE12345")).toBe(false);
    expect(isValidPan("abcde1234f")).toBe(false);
  });

  it("masks to last four only", () => {
    expect(maskAadhaar("9012")).toBe("XXXX XXXX 9012");
    expect(maskAadhaar(null)).toBeNull();
  });
});

describe("customer schema", () => {
  const base = {
    partyType: "individual",
    partyName: "Ravi Kumar",
    villageTown: "Narava",
    district: "Visakhapatnam",
    state: "Andhra Pradesh",
    pinCode: "530027",
    mobile: "+91 98765 43210",
    pan: "abcde1234f",
  };

  it("normalises mobile, PAN and drops blanks", () => {
    const r = customerCreateSchema.parse({ ...base, relationName: "  ", phoneOffice: "" });
    expect(r.mobile).toBe("9876543210");
    expect(r.pan).toBe("ABCDE1234F");
    expect(r.relationName).toBeUndefined();
  });

  it("requires one identity document on create", () => {
    const { pan: _pan, ...noId } = base;
    const r = customerCreateSchema.safeParse(noId);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]!.message).toMatch(/identity document/);
  });

  it("rejects bad PIN, mobile, state and underage individuals", () => {
    expect(customerCreateSchema.safeParse({ ...base, pinCode: "012345" }).success).toBe(false);
    expect(customerCreateSchema.safeParse({ ...base, mobile: "1234567890" }).success).toBe(false);
    expect(customerCreateSchema.safeParse({ ...base, state: "Atlantis" }).success).toBe(false);
    const year = new Date().getUTCFullYear() - 10;
    expect(customerCreateSchema.safeParse({ ...base, dob: `${year}-01-01` }).success).toBe(false);
  });

  it("rejects impossible dates", () => {
    expect(customerCreateSchema.safeParse({ ...base, dob: "1990-02-31" }).success).toBe(false);
  });

  it("computes age on the birthday boundary", () => {
    expect(ageOn("2000-06-15", new Date("2026-06-14T00:00:00Z"))).toBe(25);
    expect(ageOn("2000-06-15", new Date("2026-06-15T00:00:00Z"))).toBe(26);
  });

  it("requires a guarantor ID number whenever a type is chosen", () => {
    const g = { name: "Suresh", mobile: "9876543210" };
    expect(guarantorSchema.safeParse({ ...g, idType: "pan" }).success).toBe(false);
    expect(guarantorSchema.safeParse({ ...g, idType: "pan", idNumber: "ABCDE1234F" }).success).toBe(true);
    expect(guarantorSchema.safeParse(g).success).toBe(true);
  });
});
