import { z } from "zod";
import { blank, dateString, oneOf, reqStr } from "./zodHelpers.js";

export const VEHICLE_CATEGORIES = [
  { value: "two_wheeler", label: "Two-wheeler", wheels: 2 },
  { value: "three_wheeler", label: "Three-wheeler", wheels: 3 },
  { value: "car", label: "Car / Jeep", wheels: 4 },
  { value: "lcv", label: "Light commercial vehicle", wheels: 4 },
  { value: "hcv", label: "Heavy commercial vehicle", wheels: 6 },
  { value: "tractor", label: "Tractor", wheels: 4 },
  { value: "other", label: "Other", wheels: 4 },
] as const;

export const VEHICLE_TYPES = [
  { value: "non_transport", label: "Non-transport (private)" },
  { value: "transport", label: "Transport (commercial)" },
] as const;

export const VEHICLE_CONDITIONS = [
  { value: "new", label: "New" },
  { value: "used", label: "Used" },
] as const;

export const INSURANCE_DUE_SOON_DAYS = 30;
export type InsuranceStatus = "expired" | "due_soon" | "valid" | "missing";

/** `days` is whole days from today (India date) to the due date: negative once the date has passed. */
export function insuranceStatus(days: number | null | undefined): InsuranceStatus {
  if (days === null || days === undefined) return "missing";
  if (days < 0) return "expired";
  if (days <= INSURANCE_DUE_SOON_DAYS) return "due_soon";
  return "valid";
}

export const normalizeVehicleId = (v: string): string => v.replace(/[\s-]/g, "").toUpperCase();

/** State series (AP39AB1234, AP09Z1234) and Bharat series (22BH1234AA). */
export const REGISTRATION_RE = /^(?:[A-Z]{2}\d{1,2}[A-Z]{1,3}\d{1,4}|\d{2}BH\d{4}[A-Z]{1,2})$/;
export const ENGINE_CHASSIS_RE = /^[A-Z0-9]{5,25}$/;

const normalized = (v: unknown): unknown => (typeof v === "string" ? normalizeVehicleId(v) : v);

const idField = (label: string) =>
  z.preprocess(
    normalized,
    z
      .string({ error: (i) => (i.input === undefined ? `${label} is required` : undefined) })
      .min(1, `${label} is required`)
      .regex(ENGINE_CHASSIS_RE, `${label} must be 5 to 25 letters or digits`),
  );

const optionalUuid = (message: string) => z.preprocess(blank, z.string().uuid(message).optional());

const wheels = z.preprocess(
  (v) => (typeof v === "string" ? (v.trim() === "" ? undefined : Number(v)) : v),
  z
    .number({ error: (i) => (i.input === undefined ? "Number of wheels is required" : "Number of wheels must be a number") })
    .int("Number of wheels must be a whole number")
    .min(2, "A vehicle has at least 2 wheels")
    .max(18, "Number of wheels cannot be more than 18"),
);

export const vehicleSchema = z
  .object({
    category: oneOf("category", VEHICLE_CATEGORIES),
    manufacturer: reqStr("Manufacturer", 2, 60),
    model: reqStr("Vehicle model", 1, 80),
    wheels,
    vehicleType: oneOf("vehicle type", VEHICLE_TYPES),
    condition: oneOf("condition", VEHICLE_CONDITIONS),
    registrationNo: z.preprocess(
      (v) => blank(normalized(v)),
      z.string().regex(REGISTRATION_RE, "Enter a registration number like AP39AB1234").optional(),
    ),
    engineNo: idField("Engine number"),
    chassisNo: idField("Chassis number"),
    insuranceDueDate: dateString("Insurance due date"),
    customerId: optionalUuid("Choose a valid customer"),
    dealerId: optionalUuid("Choose a valid dealer"),
    status: z.enum(["active", "inactive"]).default("active"),
  })
  .superRefine((v, ctx) => {
    if (v.insuranceDueDate && (v.insuranceDueDate < "2000-01-01" || v.insuranceDueDate > "2100-12-31")) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["insuranceDueDate"], message: "Insurance due date is out of range" });
    }
  });
export type VehicleInput = z.output<typeof vehicleSchema>;

export interface VehicleListRow {
  id: string;
  vehicleNo: string;
  registrationNo: string | null;
  category: string;
  manufacturer: string;
  model: string;
  customerId: string | null;
  customerNo: string | null;
  customerName: string | null;
  insuranceDueDate: string | null;
  insuranceDays: number | null;
  status: "active" | "inactive";
}

export interface VehicleDetail extends VehicleListRow {
  wheels: number;
  vehicleType: string;
  condition: string;
  engineNo: string;
  chassisNo: string;
  dealerId: string | null;
  dealerName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InsuranceSummary {
  expired: number;
  dueSoon: number;
}
