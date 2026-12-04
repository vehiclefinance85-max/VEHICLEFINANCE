import { z } from "zod";

/** Form inputs arrive as strings; an empty or whitespace-only string means "not provided". */
export const blank = (v: unknown): unknown => (typeof v === "string" && v.trim() === "" ? undefined : v);

export const str = (label: string, max: number) =>
  z.preprocess(blank, z.string().trim().max(max, `${label} must be at most ${max} characters`).optional());

export const reqStr = (label: string, min: number, max: number) => {
  // An empty value is "required"; the length rule only applies once something has been typed.
  let s = z.string({ error: (i) => (i.input === undefined ? `${label} is required` : undefined) }).min(1, `${label} is required`);
  if (min > 1) s = s.min(min, `${label} must be at least ${min} characters`);
  return z.preprocess((v) => (typeof v === "string" ? v.trim() : v), s.max(max, `${label} must be at most ${max} characters`));
};

export const oneOf = <T extends readonly { value: string }[]>(label: string, items: T) =>
  z.enum(items.map((i) => i.value) as [string, ...string[]], { error: () => `Choose a valid ${label.toLowerCase()}` });

/** A calendar date as YYYY-MM-DD. Impossible dates such as 2026-02-31 are rejected. */
export const isRealDate = (v: string): boolean => {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
};

export const dateString = (label: string) =>
  z.preprocess(
    blank,
    z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, `${label} must be a valid date`)
      .refine(isRealDate, `${label} must be a valid date`)
      .optional(),
  );
