import type { RequestHandler } from "express";
import rateLimit from "express-rate-limit";
import { HttpError } from "./errors.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Refuses state-changing requests that a browser says came from another site. The session cookie is already SameSite=Strict;
 * this is the second lock. Requests with no Origin header (scripts, curl, server-to-server) are not browser cross-site requests
 * and are judged by the session cookie alone.
 */
export const originGuard = (allowed: readonly string[]): RequestHandler => {
  const ok = new Set(allowed.map((o) => o.replace(/\/$/, "")));
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    const origin = req.header("origin");
    if (origin !== undefined && !ok.has(origin)) throw new HttpError(403, "Request blocked: it did not come from this application");
    next();
  };
};

/** Responses carry financial and personal data; browsers and proxies must not keep copies. */
export const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
};

/** One ceiling per client address for the whole API. Sign-in and KYC reveal have their own, tighter limits. */
export const apiLimiter = (perMinute: number): RequestHandler =>
  rateLimit({ windowMs: 60_000, limit: perMinute, standardHeaders: true, legacyHeaders: false, handler: (_req, _res, next) => next(new HttpError(429, "Too many requests. Please slow down and try again shortly.")) });

/**
 * PostgreSQL cannot store a NUL character in text; it answers with an error that would surface as a 500. A NUL is never legitimate
 * input, so it is refused up front, wherever it hides: the path, the query string or the JSON body. Absurdly deep nesting is refused for the same reason.
 */
const hasNul = (v: unknown, depth = 0): boolean => {
  if (typeof v === "string") return v.includes("\u0000");
  if (v === null || typeof v !== "object" || Buffer.isBuffer(v)) return false;
  if (depth > 20) return true; // no legitimate request nests this deeply; refuse rather than scan without bound
  return Object.entries(v).some(([k, x]) => k.includes("\u0000") || hasNul(x, depth + 1));
};
export const rejectNul: RequestHandler = (req, _res, next) => {
  let path = req.path;
  try { path = decodeURIComponent(req.path); } catch { throw new HttpError(400, "The address is not valid"); }
  if (path.includes("\u0000") || hasNul(req.query) || hasNul(req.body)) throw new HttpError(400, "The request contains a character that is not allowed");
  next();
};
