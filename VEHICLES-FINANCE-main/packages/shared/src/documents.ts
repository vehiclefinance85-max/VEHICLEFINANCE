import { z } from "zod";
import type { Module } from "./rbac.js";

export const DOCUMENT_MAX_BYTES = 5 * 1024 * 1024;

/** Which module's permissions govern the documents attached to each kind of record. */
export const DOCUMENT_ENTITIES = {
  customer: { label: "Customer", module: "customers" as Module },
  vehicle: { label: "Vehicle", module: "vehicles" as Module },
  finance_account: { label: "Finance account", module: "finance" as Module },
  recovery_case: { label: "Recovery case", module: "finance" as Module },
} as const;
export type DocumentEntity = keyof typeof DOCUMENT_ENTITIES;
export const DOCUMENT_ENTITY_KEYS = Object.keys(DOCUMENT_ENTITIES) as [DocumentEntity, ...DocumentEntity[]];

export const DOCUMENT_CATEGORIES = [
  { value: "identity", label: "Identity proof" },
  { value: "address_proof", label: "Address proof" },
  { value: "income_proof", label: "Income proof" },
  { value: "rc_book", label: "RC book" },
  { value: "insurance", label: "Insurance" },
  { value: "agreement", label: "Agreement" },
  { value: "invoice", label: "Invoice" },
  { value: "notice", label: "Notice or letter" },
  { value: "photo", label: "Photograph" },
  { value: "other", label: "Other" },
] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number]["value"];
export const DOCUMENT_CATEGORY_VALUES = DOCUMENT_CATEGORIES.map((c) => c.value) as [DocumentCategory, ...DocumentCategory[]];

export const DOCUMENT_MIME_TYPES = ["application/pdf", "image/png", "image/jpeg"] as const;
export type DocumentMime = (typeof DOCUMENT_MIME_TYPES)[number];

/** The real type, judged from the file's own first bytes. The browser's claim is never trusted. */
export function sniffMime(b: Uint8Array): DocumentMime | null {
  const at = (i: number, ...v: number[]): boolean => v.every((x, k) => b[i + k] === x);
  if (b.length >= 5 && at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return "application/pdf";
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  return null;
}

export const documentUploadQuery = z.object({
  entityType: z.enum(DOCUMENT_ENTITY_KEYS),
  entityId: z.string().uuid(),
  category: z.enum(DOCUMENT_CATEGORY_VALUES),
  title: z.string().trim().min(1, "Enter a title").max(120),
  filename: z.string().trim().min(1).max(200),
});
export const documentVoidSchema = z.object({ reason: z.string().trim().min(3, "Give a reason (at least 3 characters)").max(300) });

export interface DocumentRow {
  id: string;
  entityType: DocumentEntity;
  entityId: string;
  entityLabel: string;
  category: DocumentCategory;
  title: string;
  originalName: string;
  mimeType: DocumentMime;
  sizeBytes: number;
  sha256: string;
  uploadedByName: string | null;
  uploadedAt: string;
  voidedAt: string | null;
  voidReason: string | null;
}

export const LETTER_TYPES = [
  { value: "demand_notice", label: "Demand notice", help: "Asks the customer to pay the overdue installments. Needs at least one overdue installment." },
  { value: "repossession_notice", label: "Notice of repossession", help: "Gives notice that the vehicle will be taken into possession. Needs an open recovery case on the account." },
  { value: "noc", label: "No Objection Certificate", help: "Confirms the loan is fully paid. Needs a closed account with nothing outstanding." },
] as const;
export type LetterType = (typeof LETTER_TYPES)[number]["value"];
export const LETTER_TYPE_VALUES = LETTER_TYPES.map((t) => t.value) as [LetterType, ...LetterType[]];

export const issueLetterSchema = z.object({
  accountId: z.string().uuid(),
  letterType: z.enum(LETTER_TYPE_VALUES),
});

export interface LetterSnapshot {
  company: { name: string; address: string; phone: string; email: string };
  branchName: string;
  customer: { name: string; relationName: string | null; address: string; mobile: string };
  account: { accountNo: string; financeDate: string; financeAmount: number; emi: number; frequency: string };
  vehicle: { label: string; registrationNo: string | null; engineNo: string; chassisNo: string };
  outstanding: number;
  overdueAmount: number;
  overdue: { seq: number; dueDate: string; pending: number }[];
  overdueCount: number;
  caseNo: string | null;
  noticeDate: string | null;
  closedDate: string | null;
  signatory: string;
}

export interface LetterRow {
  id: string;
  letterNo: string;
  letterType: LetterType;
  letterDate: string;
  accountId: string;
  accountNo: string;
  customerName: string;
  caseNo: string | null;
  issuedByName: string | null;
  issuedAt: string;
}
