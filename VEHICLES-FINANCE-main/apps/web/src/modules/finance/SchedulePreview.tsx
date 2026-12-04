import { useMemo } from "react";
import {
  FINANCE_LIMITS,
  effectiveAnnualRate,
  formatPaise,
  generateSchedule,
  isRealDate,
  parsePaise,
  parseRateMilli,
  principalBasis,
  type Frequency,
  type InterestMethod,
  type Schedule,
} from "@vfe/shared";
import { formatDate } from "@/modules/customers/labels";
import { frequencyLabel } from "./labels";

type Values = Record<string, string | boolean>;
const s = (v: string | boolean | undefined): string => (typeof v === "string" ? v : "");

export interface Preview {
  principal: number;
  schedule: Schedule;
  upfront: number;
  effectiveRate: number;
}

/** Builds the schedule with the same engine the server uses, as soon as the inputs that drive it are valid. */
export function buildPreview(v: Values): Preview | null {
  const amount = parsePaise(s(v.financeAmount));
  const rate = parseRateMilli(s(v.interestRate));
  const n = Number(s(v.installments));
  const first = s(v.firstInstallmentDate);
  const money = (x: string): number | null => (x.trim() === "" ? 0 : parsePaise(x));
  const doc = money(s(v.docCharges)), rto = money(s(v.rtoCharges)), hp = money(s(v.hpCharges));
  const initial = money(s(v.initialPayment)), down = money(s(v.downPayment));
  if (amount === null || amount < FINANCE_LIMITS.minFinance || amount > FINANCE_LIMITS.maxFinance) return null;
  if (rate === null || rate > FINANCE_LIMITS.maxRateMilli) return null;
  if (!Number.isInteger(n) || n < 1 || n > FINANCE_LIMITS.maxInstallments) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(first) || !isRealDate(first)) return null;
  if (doc === null || rto === null || hp === null || initial === null || down === null) return null;
  const method = s(v.interestMethod) as InterestMethod;
  const frequency = s(v.frequency) as Frequency;
  if (method !== "flat" && method !== "reducing_balance") return null;
  if (!["monthly", "fortnightly", "weekly"].includes(frequency)) return null;
  const financed = v.chargesFinanced === true;
  const principal = principalBasis(amount, doc + rto + hp, financed);
  const schedule = generateSchedule({ principal, rateMilli: rate, method, frequency, count: n, firstDate: first });
  return {
    principal,
    schedule,
    upfront: initial + down + (financed ? 0 : doc + rto + hp),
    effectiveRate: effectiveAnnualRate(principal, schedule.rows, frequency),
  };
}

export function SchedulePreview({ values }: { values: Values }) {
  const p = useMemo(() => buildPreview(values), [values]);
  if (!p) {
    return <p className="text-[13px] text-ink-soft">Enter the finance amount, interest rate, number of installments and first installment date to see the schedule.</p>;
  }
  const { schedule: sc } = p;
  const last = sc.rows[sc.rows.length - 1]!;
  const method = s(values.interestMethod);
  return (
    <div className="space-y-4">
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-4">
        <Item label="Interest is charged on" value={formatPaise(p.principal)} />
        <Item label={`Installment (${frequencyLabel(s(values.frequency)).toLowerCase()})`} value={formatPaise(sc.emi)} />
        <Item label="Total interest" value={formatPaise(sc.totalInterest)} />
        <Item label="Total payable" value={formatPaise(sc.totalPayable)} />
        <Item label="First installment" value={formatDate(sc.rows[0]!.dueDate)} />
        <Item label="Last installment" value={formatDate(last.dueDate)} />
        <Item label="Last installment amount" value={formatPaise(last.amount)} />
        <Item label="Collected upfront" value={formatPaise(p.upfront)} />
      </dl>
      {method === "flat" && (
        <p className="text-xs text-ink-soft">
          Calculation: {formatPaise(p.principal)} × {s(values.interestRate)}% × {s(values.installments)} {frequencyLabel(s(values.frequency)).toLowerCase()} periods ÷ periods per year = {formatPaise(sc.totalInterest)}. This flat rate is equal to about{" "}
          <span className="font-medium text-ink">{p.effectiveRate.toFixed(2)}%</span> a year on the reducing balance.
        </p>
      )}
      {method === "reducing_balance" && (
        <p className="text-xs text-ink-soft">
          Calculation: each period's interest is the balance owed × {s(values.interestRate)}% ÷ periods per year. The installment stays level, so the interest share falls and the principal share grows.
        </p>
      )}
      <p className="text-xs text-ink-faint">Rounded to the paisa; the last installment absorbs the rounding difference.</p>
      <details className="rounded border border-line">
        <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-ink-soft">Show all {sc.rows.length} installments</summary>
        <div className="max-h-72 overflow-auto">
          <ScheduleTable rows={sc.rows} />
        </div>
      </details>
    </div>
  );
}

function Item({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-ink-faint">{label}</dt>
      <dd className="mt-0.5 text-[13px] font-medium tabular-nums">{value}</dd>
    </div>
  );
}

export function ScheduleTable({ rows }: { rows: { seq: number; dueDate: string; principal: number; interest: number; amount: number; balance: number }[] }) {
  return (
    <table className="w-full border-collapse text-left text-[13px]">
      <thead className="sticky top-0 bg-gray-50">
        <tr>
          {["No", "Due date", "Principal", "Interest", "Installment", "Balance after"].map((h, i) => (
            <th key={h} scope="col" className={`border-b border-line px-3 py-2 text-xs font-medium text-ink-soft ${i > 1 ? "text-right" : ""}`}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.seq}>
            <td className="border-b border-line px-3 py-1.5">{r.seq}</td>
            <td className="border-b border-line px-3 py-1.5">{formatDate(r.dueDate)}</td>
            <td className="border-b border-line px-3 py-1.5 text-right tabular-nums">{formatPaise(r.principal)}</td>
            <td className="border-b border-line px-3 py-1.5 text-right tabular-nums">{formatPaise(r.interest)}</td>
            <td className="border-b border-line px-3 py-1.5 text-right tabular-nums">{formatPaise(r.amount)}</td>
            <td className="border-b border-line px-3 py-1.5 text-right tabular-nums">{formatPaise(r.balance)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
