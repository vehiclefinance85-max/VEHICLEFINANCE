import { beforeAll, describe, expect, it } from "vitest";
import type { Express } from "express";
import { hasPermission, ROLES } from "@vfe/shared";
import { listRoutes, type RouteInfo } from "./routeInventory.js";

process.env.DATABASE_URL ??= "postgres://unused@localhost:1/unused";

/** The only routes that may be reached without signing in. */
const PUBLIC = new Set(["GET /api/health", "POST /api/auth/login", "POST /api/auth/login/2fa"]);
/** Signed-in routes that need no module permission because they only ever act on the caller's own account. */
const OWN_ACCOUNT = new Set([
  "POST /api/auth/logout", "GET /api/auth/me", "POST /api/auth/change-password",
  "GET /api/users/me/sessions", "POST /api/users/me/sessions/:sid/revoke", "POST /api/users/me/sessions/revoke-others",
  "GET /api/settings/company",
  // Read-only; each group is included only when the role can view that module, and every query is scoped to the selected branch.
  "GET /api/search", "GET /api/notifications",
  // Two-step verification acts only on the caller's own account and checks their password or a current code in the handler.
  "GET /api/auth/2fa", "POST /api/auth/2fa/setup", "POST /api/auth/2fa/enable", "POST /api/auth/2fa/disable", "POST /api/auth/2fa/backup-codes",
]);
/** Signed-in routes that must stay reachable while a forced password change is pending. */
const BEFORE_PASSWORD_CHANGE = new Set(["POST /api/auth/logout", "GET /api/auth/me", "POST /api/auth/change-password"]);
/** POST routes that only read: revealing a masked ID needs a role check beyond the module permission, made and audited in the handler. */
const READ_ONLY_POSTS = new Set(["POST /api/customers/:id/reveal", "POST /api/customers/:id/guarantors/:gid/reveal", "POST /api/finance/accounts/:id/reveal-bank"]);
const key = (r: RouteInfo): string => `${r.method} ${r.path}`;

let routes: RouteInfo[] = [];
beforeAll(async () => {
  const { createApp } = await import("../app.js");
  routes = listRoutes(createApp() as Express);
});

describe("every route is guarded", () => {
  it("finds the routes (guards against the walker silently seeing nothing)", () => {
    expect(routes.length).toBeGreaterThan(90);
    expect(routes.some((r) => key(r) === "POST /api/auth/login")).toBe(true);
    expect(routes.some((r) => key(r) === "GET /api/reports/:slug")).toBe(true);
  });
  it("only the listed routes are public", () => {
    expect(routes.filter((r) => !r.authenticated).map(key).sort()).toEqual([...PUBLIC].sort());
  });
  it("every signed-in route is blocked while a password change is pending, except the three that resolve it", () => {
    const open = routes.filter((r) => r.authenticated && !r.passwordCurrent).map(key).sort();
    expect(open).toEqual([...BEFORE_PASSWORD_CHANGE].sort());
  });
  it("every signed-in route names a permission, except those acting only on the caller's own account", () => {
    const missing = routes.filter((r) => r.authenticated && r.permissions.length === 0 && r.dynamicAction === null && !OWN_ACCOUNT.has(key(r))).map(key);
    expect(missing).toEqual([]);
  });
  it("the own-account allowlist has no stale entries", () => {
    const known = new Set(routes.map(key));
    expect([...OWN_ACCOUNT, ...PUBLIC, ...BEFORE_PASSWORD_CHANGE].filter((k) => !known.has(k))).toEqual([]);
  });
  it("data routes resolve and validate the branch before touching data", () => {
    const BRANCHLESS = /^\/api\/(auth|health|users|settings|administration)\b/;
    const loose = routes.filter((r) => r.authenticated && !r.branchResolved && !BRANCHLESS.test(r.path)).map(key);
    expect(loose).toEqual([]);
  });
});

describe("permissions follow the role model", () => {
  it("master-list routes resolve their module per request and all name an action", () => {
    const master = routes.filter((r) => r.path.startsWith("/api/master/:slug"));
    expect(master.length).toBeGreaterThanOrEqual(6);
    expect(master.every((r) => r.dynamicAction !== null)).toBe(true);
    expect(master.filter((r) => r.method === "GET" && r.path === "/api/master/:slug").every((r) => r.dynamicAction === "view")).toBe(true);
    expect(master.filter((r) => ["POST", "PUT", "DELETE"].includes(r.method)).map((r) => r.dynamicAction).every((a) => a !== "view")).toBe(true);
  });
  it("writes never need only a view permission", () => {
    const bad = routes.filter((r) => ["POST", "PUT", "PATCH", "DELETE"].includes(r.method) && r.permissions.length > 0 && r.permissions.every((p) => p.endsWith(":view")) && !OWN_ACCOUNT.has(key(r)) && !READ_ONLY_POSTS.has(key(r)));
    // Reports and the audit log are read-only views whose only POSTs would be a mistake; reversals are create/edit actions.
    expect(bad.map(key)).toEqual([]);
  });
  it("collection agents can reach nothing in administration, settings, reports or accounting", () => {
    for (const r of routes.filter((x) => /^\/api\/(administration|settings|reports|accounting)\b/.test(x.path) && x.permissions.length > 0)) {
      expect(r.permissions.every((p) => hasPermission("collection_agent", p)), key(r)).toBe(false);
    }
  });
  it("the auditor holds no write permission anywhere", () => {
    for (const r of routes.filter((x) => ["POST", "PUT", "PATCH", "DELETE"].includes(x.method) && x.permissions.length > 0 && !READ_ONLY_POSTS.has(key(x)))) {
      expect(r.permissions.every((p) => hasPermission("auditor", p)), key(r)).toBe(false);
    }
  });
  it("every role is exercised by at least one route it can and one it cannot reach", () => {
    for (const role of ROLES) {
      const can = routes.filter((r) => r.permissions.length > 0 && r.permissions.every((p) => hasPermission(role, p))).length;
      const cannot = routes.filter((r) => r.permissions.length > 0 && !r.permissions.every((p) => hasPermission(role, p))).length;
      expect(can, role).toBeGreaterThan(0);
      if (role !== "super_admin" && role !== "company_admin") expect(cannot, role).toBeGreaterThan(0);
    }
  });
});
