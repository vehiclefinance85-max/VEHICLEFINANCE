import { z } from "zod";
import { blank, isRealDate } from "./zodHelpers.js";
import type { Paise, StoredFinanceStatus } from "./finance.js";

export const RECOVERY_STATUSES = [
  { value: "notice_issued", label: "Notice issued" },
  { value: "recovery_pending", label: "Recovery pending" },
  { value: "seized", label: "Seized" },
  { value: "in_yard", label: "In yard" },
  { value: "released", label: "Released" },
  { value: "auctioned", label: "Auctioned" },
  { value: "settled", label: "Settled" },
] as const;
export type RecoveryStatus = (typeof RECOVERY_STATUSES)[number]["value"];

/** A case is open until the vehicle is released or the case is settled. */
export const RECOVERY_CLOSED: readonly RecoveryStatus[] = ["released", "settled"];

export const RECOVERY_TRANSITIONS: Record<RecoveryStatus, readonly RecoveryStatus[]> = {
  notice_issued: ["recovery_pending", "released"],
  recovery_pending: ["seized", "released"],
  seized: ["in_yard", "released"],
  in_yard: ["auctioned", "released"],
  auctioned: ["settled"],
  released: [],
  settled: [],
};

/** Finance accounts that can have a recovery case opened against them. */
export const RECOVERY_ACCOUNT_STATUSES: readonly StoredFinanceStatus[] = ["active", "defaulted", "seized"];

const dateField = (label: string) =>
  z.string({ error: (i) => (i.input === undefined ? `${label} is required` : undefined) }).min(1, `${label} is required`).regex(/^\d{4}-\d{2}-\d{2}$/, `${label} must be a valid date`).refine(isRealDate, `${label} must be a valid date`);
const text = (label: string, max: number) => z.preprocess(blank, z.string().trim().max(max, `${label} must be at most ${max} characters`).optional());
const optionalUuid = (label: string) => z.preprocess(blank, z.string().uuid(`Choose a valid ${label}`).optional());

export const recoveryCreateSchema = z.object({
  accountId: z.string({ error: (i) => (i.input === undefined ? "Finance account is required" : undefined) }).min(1, "Finance account is required").uuid("Choose a valid finance account"),
  noticeDate: dateField("Notice date"),
  reason: z.preprocess((v) => (typeof v === "string" ? v.trim() : v), z.string({ error: (i) => (i.input === undefined ? "Reason is required" : undefined) }).min(3, "Reason is required").max(300, "Reason must be at most 300 characters")),
  recoveryOfficerId: optionalUuid("recovery officer"),
  vehicleLocation: text("Vehicle location", 200),
  remarks: text("Remarks", 500),
});
export type RecoveryCreate = z.output<typeof recoveryCreateSchema>;

/** Details that can still be edited while the case is open. */
export const recoveryUpdateSchema = recoveryCreateSchema.omit({ accountId: true, noticeDate: true });

const money = (label: string, allowZero: boolean) =>
  z.preprocess(
    (v) => (typeof v === "number" ? String(v) : typeof v === "string" ? v.trim().replace(/,/g, "") : v),
    z
      .string({ error: (i) => (i.input === undefined ? `${label} is required` : undefined) })
      .min(1, `${label} is required`)
      .regex(/^\d{1,12}(\.\d{1,2})?$/, `${label} must be an amount in rupees, up to 2 decimals`)
      .transform((s) => {
        const [r = "0", p = ""] = s.split(".");
        return Number(r) * 100 + Number(p.padEnd(2, "0"));
      })
      .refine((p) => allowZero || p > 0, `${label} must be more than zero`),
  );

export const recoveryStatusSchema = z
  .object({
    to: z.enum(["recovery_pending", "seized", "in_yard", "released", "auctioned", "settled"], { error: () => "Choose a valid status" }),
    date: z.preprocess(blank, dateField("Date").optional()),
    note: text("Note", 300),
    location: text("Location", 200),
    yardName: text("Yard", 120),
    amount: z.preprocess(blank, z.unknown().optional()),
  })
  .superRefine((d, ctx) => {
    const need = (field: string, ok: unknown, message: string) => {
      if (!ok) ctx.addIssue({ code: "custom", path: [field], message });
    };
    if (d.to === "seized") need("location", d.location, "Vehicle location is required");
    if (d.to === "in_yard") need("yardName", d.yardName, "Yard name is required");
    if (d.to === "released") need("note", d.note, "A reason is required to release the vehicle");
    if (d.to === "auctioned" || d.to === "settled") {
      const r = money(d.to === "auctioned" ? "Auction amount" : "Settlement amount", d.to === "settled").safeParse(d.amount);
      if (!r.success) ctx.addIssue({ code: "custom", path: ["amount"], message: r.error.issues[0]!.message });
    }
  });
export type RecoveryStatusInput = z.input<typeof recoveryStatusSchema>;

/** Parses the amount field of a status change that carries one, in paise. */
export const parseRecoveryAmount = (to: string, raw: unknown): Paise | null => {
  const r = money("Amount", to === "settled").safeParse(raw);
  return r.success ? (r.data as number) : null;
};

export interface RecoveryEvent {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  eventDate: string;
  note: string | null;
  location: string | null;
  amount: Paise | null;
  byName: string | null;
  at: string;
}

export interface RecoveryListRow {
  id: string;
  caseNo: string;
  status: RecoveryStatus;
  accountId: string;
  accountNo: string;
  customerId: string;
  customerName: string;
  vehicleId: string;
  vehicleLabel: string;
  registrationNo: string | null;
  noticeDate: string;
  reason: string;
  vehicleLocation: string | null;
  outstanding: Paise;
  overdueAmount: Paise;
  overdueCount: number;
  recoveryOfficerName: string | null;
}

export interface RecoveryDetail extends RecoveryListRow {
  branchId: string;
  recoveryOfficerId: string | null;
  remarks: string | null;
  outstandingAtNotice: Paise;
  overdueAtNotice: Paise;
  overdueCountAtNotice: number;
  seizedDate: string | null;
  yardName: string | null;
  yardInDate: string | null;
  releasedDate: string | null;
  auctionDate: string | null;
  auctionAmount: Paise | null;
  settledDate: string | null;
  settlementAmount: Paise | null;
  accountStatus: string;
  createdAt: string;
  events: RecoveryEvent[];
  allowedTransitions: RecoveryStatus[];
}

export type RecoverySummary = Record<RecoveryStatus, number>;
