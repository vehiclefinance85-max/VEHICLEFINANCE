import { z } from "zod";
import { INDIAN_STATES, MOBILE_RE, PIN_RE, isValidAadhaar, isValidPan, stripSeparators } from "./validators.js";
import { blank, dateString, oneOf, reqStr, str } from "./zodHelpers.js";

export const PARTY_TYPES = [
  { value: "individual", label: "Individual" },
  { value: "proprietorship", label: "Proprietorship" },
  { value: "partnership", label: "Partnership" },
  { value: "company", label: "Company" },
] as const;

export const GENDERS = [
  { value: "male", label: "Male" },
  { value: "female", label: "Female" },
  { value: "other", label: "Other" },
] as const;

export const ID_TYPES = [
  { value: "voter_id", label: "Voter ID" },
  { value: "driving_licence", label: "Driving Licence" },
  { value: "passport", label: "Passport" },
  { value: "ration_card", label: "Ration Card" },
  { value: "other", label: "Other approved ID" },
] as const;

/** Guarantor identity can also be Aadhaar or PAN. */
export const GUARANTOR_ID_TYPES = [
  { value: "aadhaar", label: "Aadhaar" },
  { value: "pan", label: "PAN" },
  ...ID_TYPES,
] as const;

const mobile = (label: string, required: boolean) => {
  const base = z
    .string()
    .regex(MOBILE_RE, `${label} must be a 10-digit Indian mobile number`);
  const norm = (v: unknown) => (typeof v === "string" ? stripSeparators(v).replace(/^(\+91|91|0)(?=\d{10}$)/, "") : v);
  return required
    ? z.preprocess(norm, z.string({ error: (i) => (i.input === undefined ? `${label} is required` : undefined) }).regex(MOBILE_RE, `${label} must be a 10-digit Indian mobile number`))
    : z.preprocess((v) => blank(norm(v)), base.optional());
};

const landline = (label: string) =>
  z.preprocess(
    (v) => blank(typeof v === "string" ? stripSeparators(v) : v),
    z.string().regex(/^\d{6,13}$/, `${label} must be 6 to 13 digits (with STD code)`).optional(),
  );

const aadhaarField = z.preprocess(
  (v) => blank(typeof v === "string" ? stripSeparators(v) : v),
  z
    .string()
    .regex(/^\d{12}$/, "Aadhaar must be 12 digits")
    .refine(isValidAadhaar, "This is not a valid Aadhaar number")
    .optional(),
);

const panField = z.preprocess(
  (v) => blank(typeof v === "string" ? v.replace(/\s/g, "").toUpperCase() : v),
  z.string().refine(isValidPan, "PAN must look like ABCDE1234F").optional(),
);

const otherIdNumber = z.preprocess(
  (v) => blank(typeof v === "string" ? v.replace(/\s/g, "").toUpperCase() : v),
  z.string().regex(/^[A-Z0-9/-]{4,30}$/, "Enter 4 to 30 letters or digits").optional(),
);

export function ageOn(dob: string, today = new Date()): number {
  const [y, m, d] = dob.split("-").map(Number) as [number, number, number];
  let age = today.getUTCFullYear() - y;
  const beforeBirthday = today.getUTCMonth() + 1 < m || (today.getUTCMonth() + 1 === m && today.getUTCDate() < d);
  if (beforeBirthday) age -= 1;
  return age;
}

const customerShape = {
  partyType: oneOf("party type", PARTY_TYPES),
  partyName: reqStr("Party name", 2, 100),
  relationName: str("Father / husband name", 100),
  dob: dateString("Date of birth"),
  occupation: str("Occupation", 100),
  gender: z.preprocess(blank, oneOf("gender", GENDERS).optional()),
  doorNo: str("Door number", 30),
  street: str("Street name", 100),
  villageTown: reqStr("Village / town", 2, 100),
  mandal: str("Mandal", 100),
  district: reqStr("District", 2, 100),
  state: z.preprocess((v) => (typeof v === "string" ? v.trim() : v), z.enum(INDIAN_STATES, { error: () => "Choose a state" })),
  pinCode: z.preprocess(
    (v) => (typeof v === "string" ? stripSeparators(v) : v),
    z.string({ error: (i) => (i.input === undefined ? "PIN code is required" : undefined) }).regex(PIN_RE, "PIN code must be 6 digits"),
  ),
  phoneResidential: landline("Residential phone"),
  phoneOffice: landline("Office phone"),
  mobile: mobile("Mobile number", true),
  aadhaar: aadhaarField,
  pan: panField,
  otherKycType: z.preprocess(blank, oneOf("ID type", ID_TYPES).optional()),
  otherKycNumber: otherIdNumber,
  status: z.enum(["active", "inactive"]).default("active"),
};

type CustomerObject = z.ZodObject<typeof customerShape>;

function refineCustomer(schema: CustomerObject, mode: "create" | "edit") {
  return schema.superRefine((v, ctx) => {
    if (v.dob && v.partyType === "individual" && (ageOn(v.dob) < 18 || ageOn(v.dob) > 100)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["dob"], message: "Individual customers must be between 18 and 100 years old" });
    }
    if (v.dob && new Date(`${v.dob}T00:00:00Z`) > new Date()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["dob"], message: "Date of birth cannot be in the future" });
    }
    if (Boolean(v.otherKycType) !== Boolean(v.otherKycNumber)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [v.otherKycType ? "otherKycNumber" : "otherKycType"],
        message: v.otherKycType ? "Enter the ID number" : "Choose the ID type",
      });
    }
    // On create at least one identity document is required. On edit the server checks what is already on file.
    if (mode === "create" && !v.aadhaar && !v.pan && !v.otherKycNumber) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["aadhaar"], message: "Provide at least one identity document (Aadhaar, PAN or other ID)" });
    }
  });
}

export const customerCreateSchema = refineCustomer(z.object(customerShape), "create");
export const customerUpdateSchema = refineCustomer(z.object(customerShape), "edit");
export type CustomerInput = z.output<typeof customerCreateSchema>;

const guarantorBase = z.object({
  name: reqStr("Guarantor name", 2, 100),
  relationship: str("Relationship", 50),
  occupation: str("Occupation", 100),
  address: str("Address", 300),
  mobile: mobile("Mobile number", true),
  idType: z.preprocess(blank, oneOf("ID type", GUARANTOR_ID_TYPES).optional()),
  idNumber: z.preprocess((v) => blank(typeof v === "string" ? stripSeparators(v).toUpperCase() : v), z.string().max(30).optional()),
});

export const guarantorSchema = guarantorBase.superRefine((v, ctx) => {
  if (Boolean(v.idType) !== Boolean(v.idNumber)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [v.idType ? "idNumber" : "idType"],
      message: v.idType ? "Enter the ID number" : "Choose the ID type",
    });
    return;
  }
  if (!v.idType || !v.idNumber) return;
  if (v.idType === "aadhaar" && !isValidAadhaar(v.idNumber)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["idNumber"], message: "This is not a valid Aadhaar number" });
  } else if (v.idType === "pan" && !isValidPan(v.idNumber)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["idNumber"], message: "PAN must look like ABCDE1234F" });
  } else if (v.idType !== "aadhaar" && v.idType !== "pan" && !/^[A-Z0-9/-]{4,30}$/.test(v.idNumber)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["idNumber"], message: "Enter 4 to 30 letters or digits" });
  }
});
export type GuarantorInput = z.output<typeof guarantorSchema>;

export interface CustomerListRow {
  id: string;
  customerNo: string;
  partyName: string;
  partyType: string;
  mobile: string;
  villageTown: string;
  district: string;
  status: "active" | "inactive";
  createdAt: string;
}

export interface CustomerDetail extends CustomerListRow {
  relationName: string | null;
  dob: string | null;
  age: number | null;
  occupation: string | null;
  gender: string | null;
  doorNo: string | null;
  street: string | null;
  mandal: string | null;
  state: string;
  pinCode: string;
  phoneResidential: string | null;
  phoneOffice: string | null;
  aadhaarMasked: string | null;
  panMasked: string | null;
  otherKycType: string | null;
  otherKycMasked: string | null;
  updatedAt: string;
}

export interface GuarantorDetail {
  id: string;
  name: string;
  relationship: string | null;
  occupation: string | null;
  address: string | null;
  mobile: string;
  idType: string | null;
  idMasked: string | null;
}

export type RevealField = "aadhaar" | "pan" | "otherKyc";
