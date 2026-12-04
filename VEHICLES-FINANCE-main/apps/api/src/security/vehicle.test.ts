import { describe, expect, it } from "vitest";
import { INSURANCE_DUE_SOON_DAYS, REGISTRATION_RE, customerCreateSchema, insuranceStatus, vehicleSchema } from "@vfe/shared";

const base = {
  category: "car",
  manufacturer: "Maruti Suzuki",
  model: "Swift VXi",
  wheels: "4",
  vehicleType: "non_transport",
  condition: "used",
  engineNo: "k12m-1234567",
  chassisNo: "MA3 EJKD1S00123456",
};

describe("insurance status", () => {
  it("classifies by days to due date", () => {
    expect(insuranceStatus(null)).toBe("missing");
    expect(insuranceStatus(undefined)).toBe("missing");
    expect(insuranceStatus(-1)).toBe("expired");
    expect(insuranceStatus(0)).toBe("due_soon");
    expect(insuranceStatus(INSURANCE_DUE_SOON_DAYS)).toBe("due_soon");
    expect(insuranceStatus(INSURANCE_DUE_SOON_DAYS + 1)).toBe("valid");
  });
});

describe("registration numbers", () => {
  it("accepts state and Bharat series, rejects junk", () => {
    for (const ok of ["AP39AB1234", "AP09Z1234", "TS8EA0001", "22BH1234AA", "KA01MJ9999"]) expect(REGISTRATION_RE.test(ok)).toBe(true);
    for (const bad of ["1234", "AP39", "ABCDEFGH", "AP39AB12345", "ap39ab1234"]) expect(REGISTRATION_RE.test(bad)).toBe(false);
  });
});

describe("vehicle schema", () => {
  it("normalises registration, engine and chassis and coerces wheels", () => {
    const r = vehicleSchema.parse({ ...base, registrationNo: "ap 39-ab 1234" });
    expect(r.registrationNo).toBe("AP39AB1234");
    expect(r.engineNo).toBe("K12M1234567");
    expect(r.chassisNo).toBe("MA3EJKD1S00123456");
    expect(r.wheels).toBe(4);
    expect(r.status).toBe("active");
  });

  it("allows a missing registration (new vehicle) and blank optional fields", () => {
    const r = vehicleSchema.parse({ ...base, registrationNo: "  ", customerId: "", dealerId: "", insuranceDueDate: "" });
    expect(r.registrationNo).toBeUndefined();
    expect(r.customerId).toBeUndefined();
    expect(r.insuranceDueDate).toBeUndefined();
  });

  it("says 'required' for empty required fields", () => {
    const r = vehicleSchema.safeParse({ ...base, manufacturer: "", engineNo: "", chassisNo: "", wheels: "" });
    expect(r.success).toBe(false);
    if (!r.success) {
      // The API and the forms both report the first problem found for each field.
      const msg: Record<string, string> = {};
      for (const i of r.error.issues) msg[String(i.path[0])] ??= i.message;
      expect(msg.manufacturer).toMatch(/required/);
      expect(msg.engineNo).toMatch(/required/);
      expect(msg.chassisNo).toMatch(/required/);
      expect(msg.wheels).toMatch(/required/);
    }
  });

  it("rejects bad values", () => {
    expect(vehicleSchema.safeParse({ ...base, registrationNo: "NOTAREG" }).success).toBe(false);
    expect(vehicleSchema.safeParse({ ...base, wheels: "1" }).success).toBe(false);
    expect(vehicleSchema.safeParse({ ...base, wheels: "abc" }).success).toBe(false);
    expect(vehicleSchema.safeParse({ ...base, category: "spaceship" }).success).toBe(false);
    expect(vehicleSchema.safeParse({ ...base, engineNo: "abc" }).success).toBe(false);
    expect(vehicleSchema.safeParse({ ...base, insuranceDueDate: "2027-02-30" }).success).toBe(false);
    expect(vehicleSchema.safeParse({ ...base, insuranceDueDate: "1999-01-01" }).success).toBe(false);
    expect(vehicleSchema.safeParse({ ...base, customerId: "not-a-uuid" }).success).toBe(false);
  });
});

describe("shared helpers keep customer validation unchanged", () => {
  it("still reports 'required' for an empty party name", () => {
    const r = customerCreateSchema.safeParse({ partyType: "individual", partyName: "" });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.find((i) => i.path[0] === "partyName")?.message).toBe("Party name is required");
  });
});
