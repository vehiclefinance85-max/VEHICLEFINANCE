import { z, type ZodTypeAny } from "zod";
import type { Module } from "./rbac.js";

export type FieldType = "text" | "textarea" | "number" | "select" | "email";

export interface FieldSpec {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  maxLength?: number;
  min?: number;
  max?: number;
  options?: { value: string; label: string }[];
  defaultValue?: string;
  placeholder?: string;
  /** Show as a column in the list table. */
  list?: boolean;
}

export interface ResourceSpec {
  slug: string;
  table: string;
  label: string;
  plural: string;
  description: string;
  /** Permission module that guards this resource. */
  module: Module;
  /** branch: rows belong to the selected branch. userBranches: the table is branches itself. none: company-wide. */
  scope: "none" | "branch" | "userBranches";
  allowDelete: boolean;
  fields: FieldSpec[];
  searchKeys: string[];
  defaultSort: string;
  refine?: (values: Record<string, unknown>) => { path: string; message: string } | null;
}

const STATUS: FieldSpec = {
  key: "status",
  label: "Status",
  type: "select",
  required: true,
  defaultValue: "active",
  options: [
    { value: "active", label: "Active" },
    { value: "inactive", label: "Inactive" },
  ],
  list: true,
};

const CODE = (max = 20): FieldSpec => ({ key: "code", label: "Code", type: "text", required: true, maxLength: max, list: true, placeholder: "e.g. A01" });

export const RESOURCES: ResourceSpec[] = [
  {
    slug: "lines",
    table: "lines",
    label: "Line",
    plural: "Lines",
    description: "Collection lines (routes or areas) that customers are assigned to. Edit a line here to change its name or status.",
    module: "master",
    scope: "none",
    allowDelete: true,
    fields: [
      CODE(),
      { key: "name", label: "Line name", type: "text", required: true, maxLength: 100, list: true },
      { key: "description", label: "Description", type: "textarea", maxLength: 300 },
      STATUS,
    ],
    searchKeys: ["code", "name"],
    defaultSort: "code",
  },
  {
    slug: "book-numbers",
    table: "book_numbers",
    label: "Book number",
    plural: "Book Numbers",
    description: "Receipt books issued to your branch, with the range of receipt numbers each book covers.",
    module: "master",
    scope: "branch",
    allowDelete: true,
    fields: [
      CODE(),
      { key: "description", label: "Description", type: "text", maxLength: 200, list: true },
      { key: "receiptFrom", label: "Receipt from", type: "number", required: true, min: 1, list: true },
      { key: "receiptTo", label: "Receipt to", type: "number", required: true, min: 1, list: true },
      STATUS,
    ],
    searchKeys: ["code", "description"],
    defaultSort: "code",
    refine: (v) =>
      typeof v.receiptFrom === "number" && typeof v.receiptTo === "number" && v.receiptTo < v.receiptFrom
        ? { path: "receiptTo", message: "Must be the same as or greater than 'Receipt from'" }
        : null,
  },
  {
    slug: "groups",
    table: "account_groups",
    label: "Group",
    plural: "Groups",
    description: "Groups used to classify accounts and customers for reporting.",
    module: "master",
    scope: "none",
    allowDelete: true,
    fields: [
      CODE(),
      { key: "name", label: "Group name", type: "text", required: true, maxLength: 100, list: true },
      { key: "description", label: "Description", type: "textarea", maxLength: 300 },
      STATUS,
    ],
    searchKeys: ["code", "name"],
    defaultSort: "code",
  },
  {
    slug: "dealers",
    table: "dealers",
    label: "Dealer",
    plural: "Dealers",
    description: "Vehicle dealers that finance accounts are sourced through.",
    module: "master",
    scope: "none",
    allowDelete: true,
    fields: [
      CODE(),
      { key: "name", label: "Dealer name", type: "text", required: true, maxLength: 120, list: true },
      { key: "contactPerson", label: "Contact person", type: "text", maxLength: 100, list: true },
      { key: "phone", label: "Phone", type: "text", maxLength: 20, list: true },
      { key: "address", label: "Address", type: "textarea", maxLength: 300 },
      STATUS,
    ],
    searchKeys: ["code", "name", "contact_person", "phone"],
    defaultSort: "name",
  },
  {
    slug: "branches",
    table: "branches",
    label: "Branch",
    plural: "Branches",
    description: "Company branches. Branches cannot be deleted, only made inactive, so past records stay intact.",
    module: "administration",
    scope: "userBranches",
    allowDelete: false,
    fields: [
      CODE(10),
      { key: "name", label: "Branch name", type: "text", required: true, maxLength: 100, list: true },
      { key: "manager", label: "Manager", type: "text", maxLength: 100, list: true },
      { key: "phone", label: "Phone", type: "text", maxLength: 20, list: true },
      { key: "email", label: "Email", type: "email", maxLength: 120 },
      { key: "address", label: "Address", type: "textarea", maxLength: 300 },
      STATUS,
    ],
    searchKeys: ["code", "name", "manager"],
    defaultSort: "name",
  },
  {
    slug: "messages",
    table: "messages",
    label: "Message",
    plural: "Messages",
    description: "Standard message templates, such as payment reminders, reused across letters and notices.",
    module: "master",
    scope: "none",
    allowDelete: true,
    fields: [
      CODE(),
      { key: "title", label: "Title", type: "text", required: true, maxLength: 100, list: true },
      { key: "body", label: "Message text", type: "textarea", required: true, maxLength: 1000 },
      STATUS,
    ],
    searchKeys: ["code", "title"],
    defaultSort: "code",
  },
  {
    slug: "narrations",
    table: "narrations",
    label: "Narration",
    plural: "Narrations",
    description: "Standard narrations that can be picked while entering receipts, vouchers and journal entries.",
    module: "master",
    scope: "none",
    allowDelete: true,
    fields: [
      CODE(),
      { key: "narration", label: "Narration", type: "text", required: true, maxLength: 200, list: true },
      STATUS,
    ],
    searchKeys: ["code", "narration"],
    defaultSort: "code",
  },
];

export const resourceBySlug = (slug: string): ResourceSpec | undefined => RESOURCES.find((r) => r.slug === slug);

export const toSnake = (key: string): string => key.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);

function fieldSchema(f: FieldSpec): ZodTypeAny {
  const req = `${f.label} is required`;
  switch (f.type) {
    case "number": {
      const num = z
        .preprocess(
          (v) => (v === "" || v === null || v === undefined ? undefined : v),
          z.coerce
            .number({ error: (i) => (i.input === undefined ? req : `${f.label} must be a number`) })
            .int(`${f.label} must be a whole number`)
            .min(f.min ?? 0, `${f.label} must be at least ${f.min ?? 0}`)
            .max(f.max ?? 2_147_483_647),
        );
      return f.required ? num : num.optional();
    }
    case "select": {
      const values = (f.options ?? []).map((o) => o.value) as [string, ...string[]];
      const base = z.enum(values, { error: () => `Choose a valid ${f.label.toLowerCase()}` });
      return f.defaultValue ? base.default(f.defaultValue) : f.required ? base : base.optional();
    }
    case "email": {
      const s = z
        .string()
        .trim()
        .max(f.maxLength ?? 120)
        .refine((v) => v === "" || z.string().email().safeParse(v).success, "Enter a valid email address");
      return f.required ? s.refine((v) => v !== "", req) : s.optional().transform((v) => (v ? v : undefined));
    }
    default: {
      const max = f.maxLength ?? 200;
      const s = z.string().trim().max(max, `${f.label} must be at most ${max} characters`);
      return f.required ? s.min(1, req) : s.optional().transform((v) => (v ? v : undefined));
    }
  }
}

/** Builds the validation schema used by both the form (client) and the API (server). */
export function buildResourceSchema(spec: ResourceSpec): z.ZodType<Record<string, unknown>, unknown> {
  const shape: Record<string, ZodTypeAny> = {};
  for (const f of spec.fields) shape[f.key] = fieldSchema(f);
  const refine = spec.refine;
  return z.object(shape).superRefine((v, ctx) => {
    const issue = refine?.(v as Record<string, unknown>);
    if (issue) ctx.addIssue({ code: "custom", path: [issue.path], message: issue.message });
  }) as unknown as z.ZodType<Record<string, unknown>, unknown>;
}

export interface ListResponse {
  rows: Record<string, unknown>[];
  total: number;
  page: number;
  pageSize: number;
}
