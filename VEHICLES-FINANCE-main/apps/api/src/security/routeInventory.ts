import type { Express } from "express";
import type { Permission } from "@vfe/shared";
import { authenticate, requirePasswordCurrent, resolveBranch } from "../http/middleware.js";

export interface RouteInfo {
  method: string;
  path: string;
  authenticated: boolean;
  passwordCurrent: boolean;
  branchResolved: boolean;
  /** Every permission the caller must hold, from the router-level and route-level guards. */
  permissions: Permission[];
  /** Set when the module is resolved per request (master lists); the action is what the caller needs on it. */
  dynamicAction: string | null;
}

/* Express keeps its routing table in private fields. This reads it so tests can state rules about every route,
   including ones added in the future, rather than about a hand-kept list. */
/* eslint-disable @typescript-eslint/no-explicit-any */
interface State { auth: boolean; pw: boolean; branch: boolean; perms: Permission[]; dyn: string | null }

const mountOf = (layer: any): string => {
  if (layer.regexp?.fast_slash) return "";
  return String(layer.regexp.source).replace(/^\^/, "").replace(/\\\/\?\(\?=\\\/\|\$\)$/, "").replace(/\\\//g, "/");
};

function walk(stack: any[], prefix: string, inherited: State, out: RouteInfo[]): void {
  const state: State = { ...inherited, perms: [...inherited.perms] };
  const apply = (fn: unknown, into: State): void => {
    if (fn === authenticate) into.auth = true;
    else if (fn === requirePasswordCurrent) into.pw = true;
    else if (fn === resolveBranch) into.branch = true;
    else if (typeof fn === "function" && "dynamicPermission" in fn) into.dyn = String((fn as { dynamicPermission: string }).dynamicPermission);
    else if (typeof fn === "function" && "permission" in fn) into.perms.push((fn as { permission: Permission }).permission);
  };
  for (const layer of stack) {
    if (layer.route) {
      const route = layer.route;
      const here: State = { ...state, perms: [...state.perms] };
      for (const h of route.stack) apply(h.handle, here);
      for (const method of Object.keys(route.methods)) out.push({ method: method.toUpperCase(), path: prefix + route.path, authenticated: here.auth, passwordCurrent: here.pw, branchResolved: here.branch, permissions: [...new Set(here.perms)], dynamicAction: here.dyn });
    } else if (layer.name === "router" && layer.handle?.stack) {
      walk(layer.handle.stack, prefix + mountOf(layer), state, out);
    } else {
      apply(layer.handle, state);
    }
  }
}

export function listRoutes(app: Express): RouteInfo[] {
  const out: RouteInfo[] = [];
  walk((app as any)._router.stack, "", { auth: false, pw: false, branch: false, perms: [], dyn: null }, out);
  return out;
}
