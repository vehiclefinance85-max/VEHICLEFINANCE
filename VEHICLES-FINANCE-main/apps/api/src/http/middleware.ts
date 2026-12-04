import type { Request, RequestHandler } from "express";
import { GLOBAL_BRANCH_ROLES, hasPermission, type Permission, type SessionUser } from "@vfe/shared";
import { HttpError, asyncHandler } from "./errors.js";
import { SESSION_COOKIE, loadSessionUser } from "../security/session.js";

declare module "express-serve-static-core" {
  interface Request {
    user?: SessionUser;
    sessionToken?: string;
    /** Branch the request is scoped to (validated against the user's allowed branches). */
    branchId?: string;
  }
}

export const authenticate: RequestHandler = asyncHandler(async (req, _res, next) => {
  const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
  if (!token) throw new HttpError(401, "Please sign in");
  const user = await loadSessionUser(token);
  if (!user) throw new HttpError(401, "Your session has expired. Please sign in again.");
  req.user = user;
  req.sessionToken = token;
  next();
});

/** Blocks everything except password change while a forced reset is pending. */
export const requirePasswordCurrent: RequestHandler = (req, _res, next) => {
  if (req.user?.mustChangePassword) throw new HttpError(403, "You must change your password before continuing");
  next();
};

/** The handler carries its permission as a property so the security tests can read the rule off every route. */
export const requirePermission = (permission: Permission): RequestHandler & { permission: Permission } =>
  Object.assign<RequestHandler, { permission: Permission }>(
    (req, _res, next) => {
      if (!req.user) throw new HttpError(401, "Please sign in");
      if (!hasPermission(req.user.role, permission)) throw new HttpError(403, "You do not have permission to do this");
      next();
    },
    { permission },
  );

/**
 * Resolves the branch for the request from the X-Branch-Id header.
 * Non-global roles can only select a branch they are assigned to; this is enforced here,
 * never trusted from the client.
 */
export const resolveBranch: RequestHandler = (req, _res, next) => {
  const user = req.user;
  if (!user) throw new HttpError(401, "Please sign in");
  const requested = req.header("x-branch-id");
  if (requested) {
    if (!user.branches.some((b) => b.id === requested)) throw new HttpError(403, "You do not have access to that branch");
    req.branchId = requested;
  } else if (!GLOBAL_BRANCH_ROLES.has(user.role) && user.branches.length === 1) {
    req.branchId = user.branches[0]!.id;
  }
  next();
};

export const clientIp = (req: Request): string | undefined => req.ip ?? undefined;
