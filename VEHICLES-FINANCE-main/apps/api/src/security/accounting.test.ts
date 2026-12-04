import { describe, expect, it } from "vitest";
import { buildVoucherLines, disbursementLines, interestShare, voucherSchema } from "@vfe/shared";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const base = { voucherDate: "2026-04-01", idempotencyKey: "44444444-4444-4444-8444-444444444444" };

describe("voucher lines", () => {
  it("payment credits the cash/bank account and debits each payee", () => {
    const r = voucherSchema.parse({ ...base, type: "payment", accountId: A, lines: [{ accountId: B, amount: "1,000.50" }, { accountId: C, amount: "99.50" }] });
    const { lines, total } = buildVoucherLines(r as never);
    expect(total).toBe(110000);
    expect(lines[0]).toEqual({ accountId: A, debit: 0, credit: 110000 });
    expect(lines.slice(1).map((l) => l.debit)).toEqual([100050, 9950]);
    expect(lines.reduce((s, l) => s + l.debit - l.credit, 0)).toBe(0);
  });
  it("receipt voucher is the mirror image", () => {
    const { lines } = buildVoucherLines(voucherSchema.parse({ ...base, type: "receipt", accountId: A, lines: [{ accountId: B, amount: "500" }] }) as never);
    expect(lines).toEqual([{ accountId: A, debit: 50000, credit: 0 }, { accountId: B, debit: 0, credit: 50000 }]);
  });
  it("contra moves money between two different accounts", () => {
    const { lines, total } = buildVoucherLines(voucherSchema.parse({ ...base, type: "contra", accountId: A, toAccountId: B, amount: "250" }) as never);
    expect(total).toBe(25000);
    expect(lines).toEqual([{ accountId: B, debit: 25000, credit: 0 }, { accountId: A, debit: 0, credit: 25000 }]);
    expect(voucherSchema.safeParse({ ...base, type: "contra", accountId: A, toAccountId: A, amount: "1" }).success).toBe(false);
  });
  it("journal must balance and each line is one-sided", () => {
    expect(voucherSchema.safeParse({ ...base, type: "journal", lines: [{ accountId: A, debit: "100" }, { accountId: B, credit: "100" }] }).success).toBe(true);
    const unbalanced = voucherSchema.safeParse({ ...base, type: "journal", lines: [{ accountId: A, debit: "100" }, { accountId: B, credit: "99.99" }] });
    expect(unbalanced.success).toBe(false);
    expect(JSON.stringify(unbalanced)).toContain("must be equal");
    expect(voucherSchema.safeParse({ ...base, type: "journal", lines: [{ accountId: A, debit: "1", credit: "1" }, { accountId: B, credit: "0.00" }] }).success).toBe(false);
    expect(voucherSchema.safeParse({ ...base, type: "journal", lines: [{ accountId: A, debit: "100" }] }).success).toBe(false);
  });
  it("amounts: no zero, negatives, three decimals or letters", () => {
    for (const amount of ["0", "-5", "1.234", "abc"]) expect(voucherSchema.safeParse({ ...base, type: "contra", accountId: A, toAccountId: B, amount }).success).toBe(false);
  });
  it("payment line cannot be the paying account itself", () => {
    const r = voucherSchema.safeParse({ ...base, type: "payment", accountId: A, lines: [{ accountId: A, amount: "5" }] });
    expect(r.success).toBe(false);
  });
  it("paise arithmetic is exact (no floating point drift)", () => {
    const lines = Array.from({ length: 10 }, () => ({ accountId: B, amount: "0.10" }));
    const r = voucherSchema.parse({ ...base, type: "payment", accountId: A, lines });
    expect(buildVoucherLines(r as never).total).toBe(100);
  });
});

describe("voucher validation reports everything at once", () => {
  it("an empty payment names the missing account and each blank line together", () => {
    const r = voucherSchema.safeParse({ ...base, type: "payment", lines: [{ accountId: "" }, { accountId: "" }] });
    expect(r.success).toBe(false);
    const paths = r.success ? [] : r.error.issues.map((i) => i.path.join("."));
    expect(paths).toEqual(expect.arrayContaining(["accountId", "lines.0.accountId", "lines.0.amount", "lines.1.accountId", "lines.1.amount"]));
  });
});

describe("auto-posting helpers", () => {
  it("interest shares of part payments add up exactly to the installment's interest", () => {
    const amount = 933_333, interest = 100_000;
    for (const parts of [[311_111, 311_118, 311_104], [1, 933_332], [500_000, 1, 433_332]]) {
      let paid = 0, sum = 0;
      for (const p of parts) { sum += interestShare(paid, p, interest, amount); paid += p; }
      expect(paid).toBe(amount);
      expect(sum).toBe(interest);
    }
  });
  it("is nil when there is no interest or no payment", () => {
    expect(interestShare(0, 100, 0, 1000)).toBe(0);
    expect(interestShare(0, 0, 50, 1000)).toBe(0);
  });
  it("disbursement lines balance whether charges are financed or not", () => {
    for (const financed of [true, false]) for (const cash of [true, false]) {
      const l = disbursementLines({ financeAmount: 10_000_000, docCharges: 100_000, rtoCharges: 25_000, hpCharges: 50_000, chargesFinanced: financed, cash });
      expect(l.reduce((s, x) => s + x.debit, 0)).toBe(l.reduce((s, x) => s + x.credit, 0));
    }
  });
  it("charges collected up front go to cash or bank; financed ones join the receivable", () => {
    const up = disbursementLines({ financeAmount: 100, docCharges: 10, rtoCharges: 0, hpCharges: 0, chargesFinanced: false, cash: true });
    expect(up.find((x) => x.key === "cash")?.debit).toBe(10);
    expect(up.find((x) => x.key === "hp_receivable")?.debit).toBe(100);
    const fin = disbursementLines({ financeAmount: 100, docCharges: 10, rtoCharges: 0, hpCharges: 0, chargesFinanced: true, cash: true });
    expect(fin.find((x) => x.key === "cash")).toBeUndefined();
    expect(fin.find((x) => x.key === "hp_receivable")?.debit).toBe(110);
  });
});
