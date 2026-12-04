import { describe, expect, it } from "vitest";
import {
  addMonths, effectiveAnnualRate, financeMetaSchema, financeTermsSchema, formatPaise, generateSchedule, installmentDate,
  installmentState, mulDivRound, parsePaise, parseRateMilli, paiseToDecimal, scheduleForTerms,
  type Frequency, type InterestMethod,
} from "@vfe/shared";

describe("money helpers", () => {
  it("parses and formats paise exactly", () => {
    expect(parsePaise("1234.5")).toBe(123450);
    expect(parsePaise("0.07")).toBe(7);
    expect(parsePaise("1,00,000")).toBe(10_000_000);
    for (const bad of ["-1", "1.234", "abc", "", "1e5", "1.", ".5"]) expect(parsePaise(bad)).toBeNull();
    expect(paiseToDecimal(123450)).toBe("1234.50");
    expect(formatPaise(123456789)).toBe("₹12,34,567.89");
    expect(formatPaise(99)).toBe("₹0.99");
    expect(formatPaise(10_000_000)).toBe("₹1,00,000.00");
  });
  it("rounds half up without float error", () => {
    expect(mulDivRound(1, 1, 2)).toBe(1);
    expect(mulDivRound(1, 1, 3)).toBe(0);
    expect(mulDivRound(10_000_000_000, 60_000 * 360, 52 * 100_000)).toBe(Number((2n * 10_000_000_000n * 21_600_000n + 5_200_000n) / 10_400_000n));
  });
  it("parses rates in thousandths of a percent", () => {
    expect(parseRateMilli("12")).toBe(12000);
    expect(parseRateMilli("12.5")).toBe(12500);
    expect(parseRateMilli("0.001")).toBe(1);
    expect(parseRateMilli("12.5555")).toBeNull();
    expect(parseRateMilli("-1")).toBeNull();
  });
});

describe("dates", () => {
  it("clamps month ends and does not drift", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(installmentDate("2026-01-31", "monthly", 2)).toBe("2026-03-31");
    expect(installmentDate("2026-01-31", "monthly", 13)).toBe("2027-02-28");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
  });
  it("steps weekly and fortnightly in whole days", () => {
    expect(installmentDate("2026-03-01", "weekly", 2)).toBe("2026-03-15");
    expect(installmentDate("2026-03-01", "fortnightly", 3)).toBe("2026-04-12");
  });
});

const base = { principal: 10_000_000, rateMilli: 12_000, frequency: "monthly" as Frequency, count: 12, firstDate: "2026-02-01" };

describe("flat schedule", () => {
  it("₹1,00,000 at 12% for 12 months", () => {
    const s = generateSchedule({ ...base, method: "flat" });
    expect(s.totalInterest).toBe(1_200_000);
    expect(s.totalPayable).toBe(11_200_000);
    expect(s.emi).toBe(933_333);
    expect(s.rows[11]!.amount).toBe(933_337);
    expect(s.rows.reduce((a, r) => a + r.amount, 0)).toBe(11_200_000);
  });
  it("handles zero rate", () => {
    const s = generateSchedule({ ...base, method: "flat", rateMilli: 0 });
    expect(s.totalInterest).toBe(0);
    expect(s.rows.every((r) => r.interest === 0)).toBe(true);
    expect(s.rows[11]!.balance).toBe(0);
  });
  it("a single installment carries all interest", () => {
    const s = generateSchedule({ ...base, method: "flat", count: 1 });
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]!.balance).toBe(0);
  });
});

describe("reducing balance schedule", () => {
  it("₹1,00,000 at 12% for 12 months has EMI 8,884.88", () => {
    const s = generateSchedule({ ...base, method: "reducing_balance" });
    expect(s.emi).toBe(888_488);
    expect(s.rows[0]!.interest).toBe(100_000); // 1% of 1,00,000
    expect(s.rows[11]!.balance).toBe(0);
    expect(s.rows[0]!.interest).toBeGreaterThan(s.rows[11]!.interest);
  });
  it("zero rate splits principal evenly", () => {
    const s = generateSchedule({ ...base, method: "reducing_balance", rateMilli: 0 });
    expect(s.totalInterest).toBe(0);
    expect(s.rows[11]!.balance).toBe(0);
  });
  it("flat 12% is roughly 21-22% reducing", () => {
    const s = generateSchedule({ ...base, method: "flat" });
    const eff = effectiveAnnualRate(base.principal, s.rows, "monthly");
    expect(eff).toBeGreaterThan(21);
    expect(eff).toBeLessThan(23);
    const r = generateSchedule({ ...base, method: "reducing_balance" });
    expect(effectiveAnnualRate(base.principal, r.rows, "monthly")).toBeCloseTo(12, 1);
  });
});

describe("schedule invariants (randomised)", () => {
  it("holds for many random inputs", () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const methods: InterestMethod[] = ["flat", "reducing_balance"];
    const freqs: Frequency[] = ["monthly", "fortnightly", "weekly"];
    for (let t = 0; t < 500; t++) {
      const principal = 100_000 + Math.floor(rnd() * 1_000_000_000);
      const rateMilli = rnd() < 0.1 ? Math.floor(rnd() * 5) : Math.floor(rnd() * 60_000);
      const count = 1 + Math.floor(rnd() * 360);
      const method = methods[Math.floor(rnd() * 2)]!;
      const frequency = freqs[Math.floor(rnd() * 3)]!;
      const s = generateSchedule({ principal, rateMilli, method, frequency, count, firstDate: "2026-01-31" });
      const label = JSON.stringify({ principal, rateMilli, count, method, frequency });
      expect(s.rows).toHaveLength(count);
      expect(s.rows.reduce((a, r) => a + r.principal, 0), label).toBe(principal);
      expect(s.rows.reduce((a, r) => a + r.amount, 0), label).toBe(s.totalPayable);
      expect(s.totalPayable, label).toBe(principal + s.totalInterest);
      expect(s.rows[count - 1]!.balance, label).toBe(0);
      for (let i = 0; i < count; i++) {
        const r = s.rows[i]!;
        expect(r.principal, label).toBeGreaterThanOrEqual(0);
        expect(r.interest, label).toBeGreaterThanOrEqual(0);
        expect(r.amount, label).toBe(r.principal + r.interest);
        if (i > 0) expect(r.dueDate > s.rows[i - 1]!.dueDate, label).toBe(true);
      }
    }
  });
});

describe("installment state", () => {
  it("derives from payments and the date", () => {
    const r = { amount: 1000, paidAmount: 0, dueDate: "2026-03-01" };
    expect(installmentState(r, "2026-03-01")).toBe("upcoming");
    expect(installmentState(r, "2026-03-02")).toBe("overdue");
    expect(installmentState({ ...r, paidAmount: 400 }, "2026-02-01")).toBe("partial");
    expect(installmentState({ ...r, paidAmount: 400 }, "2026-04-01")).toBe("overdue");
    expect(installmentState({ ...r, paidAmount: 1000 }, "2026-04-01")).toBe("paid");
  });
});

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const terms = {
  customerId: U1, vehicleId: U2, financeDate: "2026-01-10", initialPayment: "", downPayment: "20,000", financeAmount: "1,00,000",
  docCharges: "1000", rtoCharges: "", hpCharges: "500", chargesFinanced: false, interestRate: "12", interestMethod: "flat",
  frequency: "monthly", installments: "12", firstInstallmentDate: "2026-02-10", paymentMode: "cash",
};

describe("finance terms schema", () => {
  it("converts text to paise and builds the schedule", () => {
    const p = financeTermsSchema.parse(terms);
    expect(p.financeAmount).toBe(10_000_000);
    expect(p.downPayment).toBe(2_000_000);
    expect(p.initialPayment).toBe(0);
    expect(p.interestRate).toBe(12_000);
    const s = scheduleForTerms(p);
    expect(s.principal).toBe(10_000_000);
    expect(s.totalPayable).toBe(11_200_000);
    expect(scheduleForTerms({ ...p, chargesFinanced: true }).principal).toBe(10_000_000 + 150_000);
  });
  it("rejects bad input with field-level messages", () => {
    const bad = (o: object) => {
      const r = financeTermsSchema.safeParse({ ...terms, ...o });
      return r.success ? null : r.error.issues[0]!;
    };
    expect(bad({ financeAmount: "" })?.message).toBe("Finance amount is required");
    expect(bad({ financeAmount: "500" })?.message).toContain("at least");
    expect(bad({ financeAmount: "1.234" })?.path).toEqual(["financeAmount"]);
    expect(bad({ interestRate: "61" })?.message).toContain("cannot be more");
    expect(bad({ installments: "0" })?.path).toEqual(["installments"]);
    expect(bad({ installments: "361" })?.path).toEqual(["installments"]);
    expect(bad({ firstInstallmentDate: "2026-01-09" })?.path).toEqual(["firstInstallmentDate"]);
    expect(bad({ firstInstallmentDate: "2027-06-01" })?.path).toEqual(["firstInstallmentDate"]);
    expect(bad({ financeDate: "2026-02-31" })?.path).toEqual(["financeDate"]);
    expect(bad({ interestMethod: "compound" })?.path).toEqual(["interestMethod"]);
    expect(bad({ paymentMode: "cheque" })?.path).toEqual(["bankName"]);
    expect(bad({ paymentMode: "cheque", bankName: "SBI", ifsc: "bad" })?.path).toEqual(["ifsc"]);
    expect(bad({ bankAccountNo: "123" })?.path).toEqual(["bankAccountNo"]);
    expect(bad({ customerId: "x" })?.path).toEqual(["customerId"]);
    expect(bad({ paymentMode: "cheque", bankName: "SBI", ifsc: "sbin0001234", bankAccountNo: "1234 5678 9012" })).toBeNull();
  });
  it("meta schema refuses financial fields", () => {
    expect(financeMetaSchema.safeParse({ paymentMode: "cash", remarks: "x" }).success).toBe(true);
    expect(financeMetaSchema.safeParse({ paymentMode: "cash", financeAmount: "5" }).success).toBe(false);
  });
});

describe("omitted optional amounts", () => {
  it("default to zero, while the finance amount stays required", () => {
    const { initialPayment: _a, downPayment: _b, docCharges: _c, ...rest } = terms;
    const p = financeTermsSchema.parse(rest);
    expect([p.initialPayment, p.downPayment, p.docCharges]).toEqual([0, 0, 0]);
    const { financeAmount: _f, ...noAmount } = terms;
    expect(financeTermsSchema.safeParse(noAmount).success).toBe(false);
  });
});
