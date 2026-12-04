import { describe, expect, it } from "vitest";
import { MODULES, ROLES, hasPermission, visibleModules } from "@vfe/shared";
import { hashToken } from "./session.js";

describe("rbac", () => {
  it("gives super admin every permission", () => {
    for (const m of MODULES) expect(hasPermission("super_admin", `${m}:delete`)).toBe(true);
  });

  it("makes the auditor strictly read-only", () => {
    for (const m of MODULES) {
      expect(hasPermission("auditor", `${m}:create`)).toBe(false);
      expect(hasPermission("auditor", `${m}:edit`)).toBe(false);
      expect(hasPermission("auditor", `${m}:delete`)).toBe(false);
    }
    expect(hasPermission("auditor", "reports:view")).toBe(true);
  });

  it("only lets admins delete", () => {
    for (const r of ROLES) {
      if (r === "super_admin" || r === "company_admin") continue;
      for (const m of MODULES) expect(hasPermission(r, `${m}:delete`)).toBe(false);
    }
  });

  it("keeps collection agents away from accounting and administration", () => {
    const mods = visibleModules("collection_agent");
    expect(mods).not.toContain("accounting");
    expect(mods).not.toContain("administration");
    expect(mods).toContain("collections");
  });

  it("restricts administration create to admins", () => {
    expect(hasPermission("branch_manager", "administration:create")).toBe(false);
    expect(hasPermission("company_admin", "administration:create")).toBe(true);
  });
});

describe("session tokens", () => {
  it("hashes deterministically and never returns the raw token", () => {
    const h = hashToken("abc");
    expect(h).toBe(hashToken("abc"));
    expect(h).not.toContain("abc");
    expect(h).toHaveLength(64);
  });
});
