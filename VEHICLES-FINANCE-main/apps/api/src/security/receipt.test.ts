import { describe, expect, it } from "vitest";
import { allocateReceipt, amountInWords, receiptSchema, reverseSchema, rupeesInWords } from "@vfe/shared";

const inst = (seq: number, amount: number, paidAmount = 0) => ({ id: `i${seq}`, seq, amount, paidAmount });
const U = "11111111-1111-4111-8111-111111111111";
const K = "33333333-3333-4333-8333-333333333333";

describe("allocateReceipt", () => {
  const dues = [inst(3, 1000), inst(1, 1000, 1000), inst(2, 1000, 400), inst(4, 1000)];
  it("fills the oldest unpaid installment first and skips paid ones", () => {
    const r = allocateReceipt(dues, 600);
    expect(r.allocations).toEqual([{ installmentId: "i2", seq: 2, amount: 600 }]);
    expect(r.unallocated).toBe(0);
  });
  it("a part payment leaves the rest owing", () => {
    expect(allocateReceipt(dues, 250).allocations).toEqual([{ installmentId: "i2", seq: 2, amount: 250 }]);
  });
  it("runs on into later installments (advance)", () => {
    const r = allocateReceipt(dues, 1800);
    expect(r.allocations.map((a) => [a.seq, a.amount])).toEqual([[2, 600], [3, 1000], [4, 200]]);
    expect(r.unallocated).toBe(0);
  });
  it("reports what could not be placed", () => {
    expect(allocateReceipt(dues, 2700).unallocated).toBe(100);
    expect(allocateReceipt([inst(1, 500, 500)], 10).unallocated).toBe(10);
  });
  it("always adds up exactly (randomised)", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let t = 0; t < 500; t++) {
      const n = 1 + Math.floor(rnd() * 20);
      const rows = Array.from({ length: n }, (_, k) => { const amount = 100 + Math.floor(rnd() * 100000); return inst(k + 1, amount, rnd() < 0.3 ? Math.floor(rnd() * amount) : 0); });
      const owed = rows.reduce((s, r) => s + r.amount - r.paidAmount, 0);
      const pay = 1 + Math.floor(rnd() * owed * 1.2);
      const { allocations, unallocated } = allocateReceipt(rows, pay);
      expect(allocations.reduce((s, a) => s + a.amount, 0) + unallocated).toBe(pay);
      expect(unallocated).toBe(Math.max(0, pay - owed));
      for (const a of allocations) {
        const row = rows.find((r) => r.id === a.installmentId)!;
        expect(a.amount).toBeGreaterThan(0);
        expect(a.amount).toBeLessThanOrEqual(row.amount - row.paidAmount);
      }
      // only the last touched installment may be partly filled
      const partial = allocations.filter((a) => a.amount < rows.find((r) => r.id === a.installmentId)!.amount - rows.find((r) => r.id === a.installmentId)!.paidAmount);
      expect(partial.length).toBeLessThanOrEqual(1);
    }
  });
});

describe("amountInWords (Indian system)", () => {
  it("reads rupees and paise", () => {
    expect(amountInWords(0)).toBe("Rupees Zero Only");
    expect(amountInWords(100)).toBe("Rupees One Only");
    expect(amountInWords(5)).toBe("Rupees Zero and Five Paise Only");
    expect(amountInWords(1_234_550)).toBe("Rupees Twelve Thousand Three Hundred Forty Five and Fifty Paise Only");
    expect(amountInWords(10_000_000)).toBe("Rupees One Lakh Only");
    expect(amountInWords(11_200_000)).toBe("Rupees One Lakh Twelve Thousand Only");
    expect(amountInWords(123_456_789)).toBe("Rupees Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven and Eighty Nine Paise Only");
    expect(amountInWords(1_000_000_000)).toBe("Rupees One Crore Only");
    expect(rupeesInWords(1_00_00_000 * 100 + 21)).toBe("One Hundred Crore Twenty One");
    expect(rupeesInWords(1_01_01_001)).toBe("One Crore One Lakh One Thousand One");
    expect(rupeesInWords(19_99_999)).toBe("Nineteen Lakh Ninety Nine Thousand Nine Hundred Ninety Nine");
  });
});

const base = { accountId: U, receiptDate: "2026-11-01", amount: "9,333.33", paymentMode: "cash", idempotencyKey: K };
describe("receipt schema", () => {
  it("converts to paise", () => {
    expect(receiptSchema.parse(base).amount).toBe(933333);
  });
  it("validates each field", () => {
    const bad = (o: object) => { const r = receiptSchema.safeParse({ ...base, ...o }); return r.success ? null : r.error.issues[0]!; };
    expect(bad({ amount: "" })?.message).toBe("Amount is required");
    expect(bad({ amount: "0" })?.message).toContain("more than zero");
    expect(bad({ amount: "1.234" })?.message).toContain("2 decimals");
    expect(bad({ amount: "-5" })?.path).toEqual(["amount"]);
    expect(bad({ receiptDate: "2026-02-30" })?.path).toEqual(["receiptDate"]);
    expect(bad({ idempotencyKey: "x" })?.path).toEqual(["idempotencyKey"]);
    expect(bad({ paymentMode: "cheque" })?.path).toEqual(["instrumentNo"]);
    expect(bad({ paymentMode: "cheque", instrumentNo: "123456" })?.path).toEqual(["bankName"]);
    expect(bad({ paymentMode: "upi" })?.path).toEqual(["instrumentNo"]);
    expect(bad({ paymentMode: "cheque", instrumentNo: "123456", bankName: "SBI" })).toBeNull();
    expect(bad({ bookId: U })?.path).toEqual(["bookReceiptNo"]);
    expect(bad({ bookReceiptNo: "5" })?.path).toEqual(["bookId"]);
    expect(bad({ bookId: U, bookReceiptNo: "0" })?.path).toEqual(["bookReceiptNo"]);
    expect(bad({ bookId: U, bookReceiptNo: "12" })).toBeNull();
  });
  it("reversal needs a reason", () => {
    expect(reverseSchema.safeParse({ reason: "" }).success).toBe(false);
    expect(reverseSchema.safeParse({ reason: "Cheque bounced" }).success).toBe(true);
  });
});
