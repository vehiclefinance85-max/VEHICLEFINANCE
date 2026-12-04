import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const asyncHandler =
  (fn: RequestHandler): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    // One message per field: the first problem found, which is the most basic one (e.g. "required" before "too short").
    const fields: Record<string, string> = {};
    for (const issue of err.issues) {
      const key = issue.path.join(".");
      if (!(key in fields)) fields[key] = issue.message;
    }
    res.status(400).json({ error: "Validation failed", fields });
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, details: err.details });
    return;
  }
  // Body-parser failures (malformed JSON, oversized body) are the client's mistake, not a server fault.
  const parseType = typeof err === "object" && err && "type" in err ? (err as { type?: string }).type : undefined;
  if (parseType === "entity.parse.failed") {
    res.status(400).json({ error: "The request body is not valid JSON" });
    return;
  }
  if (parseType === "entity.too.large") {
    res.status(413).json({ error: "The request is too large" });
    return;
  }
  const pgCode = typeof err === "object" && err && "code" in err ? (err as { code?: string }).code : undefined;
  if (pgCode === "23505") {
    res.status(409).json({ error: "That record already exists" });
    return;
  }
  if (pgCode === "23503") {
    res.status(409).json({ error: "This record is in use elsewhere, so it cannot be removed. Mark it inactive instead." });
    return;
  }
  if (pgCode === "23514") {
    res.status(400).json({ error: "One of the values is outside the allowed range" });
    return;
  }
  console.error(err);
  res.status(500).json({ error: "Something went wrong. Please try again." });
};
