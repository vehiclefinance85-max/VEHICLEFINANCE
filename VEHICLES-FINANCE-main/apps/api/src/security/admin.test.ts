import { describe, expect, it } from "vitest";
import { ROLES, canManageRole, companySettingsSchema, resetPasswordSchema, updateUserSchema, AUDIT_VIEW_ROLES, hasPermission } from "@vfe/shared";
import { redact } from "./redact.js";

describe("audit redaction", () => {
  it("hides secrets at any depth and keeps ordinary values", () => {
    expect(redact({ a: 1, password: "x", nested: { token: "t", ok: [1, { passwordHash: "h", name: "n" }] }, pan: "ABCDE1234F", aadhaar: "1", panel: "keep" })).toEqual({
      a: 1, password: "[hidden]", nested: { token: "[hidden]", ok: [1, { passwordHash: "[hidden]", name: "n" }] }, pan: "[hidden]", aadhaar: "[hidden]", panel: "keep",
    });
  });
  it("passes scalars and null through and does not mutate", () => {
    expect(redact(null)).toBeNull();
    expect(redact("x")).toBe("x");
    const o = { password: "p" };
    redact(o);
    expect(o.password).toBe("p");
  });
  it("hides encrypted columns", () => {
    expect(redact({ aadhaar_enc: "z", customer_name: "ok" })).toEqual({ aadhaar_enc: "[hidden]", customer_name: "ok" });
  });
});

describe("who may manage whom", () => {
  it("only a super admin manages administrators", () => {
    for (const t of ROLES) expect(canManageRole("super_admin", t)).toBe(true);
    expect(canManageRole("company_admin", "super_admin")).toBe(false);
    expect(canManageRole("company_admin", "company_admin")).toBe(false);
    for (const t of ROLES.filter((r) => r !== "super_admin" && r !== "company_admin")) expect(canManageRole("company_admin", t)).toBe(true);
  });
  it("nobody else manages anyone", () => {
    for (const a of ["branch_manager", "accountant", "finance_officer", "collection_agent", "auditor"] as const) for (const t of ROLES) expect(canManageRole(a, t)).toBe(false);
  });
});

describe("administration permissions", () => {
  it("only admins can edit users or settings", () => {
    for (const r of ROLES) {
      const admin = r === "super_admin" || r === "company_admin";
      expect(hasPermission(r, "administration:edit")).toBe(admin);
      expect(hasPermission(r, "settings:edit")).toBe(admin);
      expect(hasPermission(r, "settings:view")).toBe(admin);
    }
  });
  it("the audit trail is for administrators and auditors", () => {
    expect([...AUDIT_VIEW_ROLES].sort()).toEqual(["auditor", "company_admin", "super_admin"]);
    for (const r of AUDIT_VIEW_ROLES) expect(hasPermission(r, "administration:view")).toBe(true);
  });
});

describe("admin input schemas", () => {
  const ok = { fullName: "Anil Kumar", email: "", role: "accountant", branchIds: ["3f2c1c1e-8a53-4f6c-9a43-0d6a1e2f9b11"] };
  it("accepts a good update and rejects bad ones", () => {
    expect(updateUserSchema.safeParse(ok).success).toBe(true);
    expect(updateUserSchema.safeParse({ ...ok, fullName: "A" }).success).toBe(false);
    expect(updateUserSchema.safeParse({ ...ok, role: "root" }).success).toBe(false);
    expect(updateUserSchema.safeParse({ ...ok, email: "nope" }).success).toBe(false);
    expect(updateUserSchema.safeParse({ ...ok, branchIds: ["x"] }).success).toBe(false);
    expect(updateUserSchema.safeParse({ ...ok, role: "super_admin", extra: 1 }).success).toBe(true);
  });
  it("applies the password policy to resets", () => {
    expect(resetPasswordSchema.safeParse({ password: "short" }).success).toBe(false);
    expect(resetPasswordSchema.safeParse({ password: "alllowercase123" }).success).toBe(false);
    expect(resetPasswordSchema.safeParse({ password: "Reset#Pass2026y" }).success).toBe(true);
  });
  it("company settings require every field and a valid email", () => {
    const c = { companyName: " Sri ", address: "", phone: "", email: "", receiptFooter: "" };
    expect(companySettingsSchema.parse(c).companyName).toBe("Sri");
    expect(companySettingsSchema.safeParse({ ...c, email: "bad" }).success).toBe(false);
    expect(companySettingsSchema.safeParse({ ...c, companyName: "x".repeat(101) }).success).toBe(false);
    expect(companySettingsSchema.safeParse({ companyName: "x" }).success).toBe(false);
  });
});
