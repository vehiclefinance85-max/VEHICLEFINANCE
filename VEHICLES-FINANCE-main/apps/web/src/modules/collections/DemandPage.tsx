import { useEffect, useState } from "react";
import { formatPaise, type DemandCollection } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { PageHeader } from "@/components/PageHeader";
import { Section } from "@/components/Section";
import { ApiError, api } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";
import { daysFromToday, todayIST } from "@/modules/transactions/labels";

const monthStart = (): string => `${todayIST().slice(0, 8)}01`;
const PRESETS = [
  { label: "This month", range: (): [string, string] => [monthStart(), todayIST()] },
  { label: "Last 7 days", range: (): [string, string] => [daysFromToday(-6), todayIST()] },
  { label: "Last 30 days", range: (): [string, string] => [daysFromToday(-29), todayIST()] },
  { label: "Last 90 days", range: (): [string, string] => [daysFromToday(-89), todayIST()] },
] as const;

export function DemandPage() {
  const { branchId } = useAuth();
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayIST());
  const [d, setD] = useState<DemandCollection | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    api<DemandCollection>(`/collections/demand?from=${from}&to=${to}`)
      .then((r) => { if (!cancelled) { setD(r); setError(null); } })
      .catch((e) => { if (!cancelled) { setD(null); setError(e instanceof ApiError ? (e.fields?.from ?? e.fields?.to ?? e.message) : "Could not load."); } });
    return () => { cancelled = true; };
  }, [from, to, branchId]);

  const input = "h-8 rounded border border-line bg-white px-2 text-xs";
  const Row = ({ k, v, strong, bad }: { k: string; v: string; strong?: boolean; bad?: boolean }) => (
    <div className="flex justify-between border-b border-line py-2 text-[13px] last:border-0">
      <dt className={strong ? "font-medium" : "text-ink-soft"}>{k}</dt>
      <dd className={`tabular-nums ${strong ? "font-semibold" : ""} ${bad ? "text-bad" : ""}`}>{v}</dd>
    </div>
  );

  return (
    <div className="max-w-3xl">
      <PageHeader title="Demand and Collection" description="For a period: what was due (including arrears brought forward), how much of it was collected, and what is still to collect. Reversed receipts are left out." />
      {!branchId ? (
        <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar first.</p>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-ink-soft">From <input type="date" aria-label="From date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={input} /></label>
            <label className="flex items-center gap-1 text-xs text-ink-soft">To <input type="date" aria-label="To date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className={input} /></label>
            {PRESETS.map((p) => (
              <button key={p.label} type="button" onClick={() => { const [a, b] = p.range(); setFrom(a); setTo(b); }} className="h-8 rounded border border-line bg-white px-2.5 text-xs text-ink-soft hover:bg-gray-50">{p.label}</button>
            ))}
          </div>
          {error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{error}</p>}
          {d && (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded border border-line bg-white p-4"><p className="text-xs text-ink-faint">Total demand</p><p className="mt-1 text-lg font-semibold tabular-nums">{formatPaise(d.totalDemand)}</p></div>
                <div className="rounded border border-line bg-white p-4"><p className="text-xs text-ink-faint">Amount collected</p><p className="mt-1 text-lg font-semibold tabular-nums">{formatPaise(d.collected)}</p></div>
                <div className="rounded border border-line bg-white p-4"><p className="text-xs text-ink-faint">Collection</p><p className="mt-1 text-lg font-semibold tabular-nums">{d.percentage === null ? "—" : `${d.percentage}%`}</p></div>
              </div>
              <Section title={`${formatDate(d.from)} to ${formatDate(d.to)}`}>
                <dl>
                  <Row k="Arrears brought forward" v={formatPaise(d.arrearsBroughtForward)} />
                  <Row k="Due in the period" v={formatPaise(d.dueInPeriod)} />
                  <Row k="Total demand" v={formatPaise(d.totalDemand)} strong />
                  <Row k="Amount collected" v={formatPaise(d.collected)} />
                  <Row k="Remaining demand" v={formatPaise(d.remaining)} strong />
                  <Row k="Pending installments" v={String(d.pendingInstallments)} />
                  <Row k="Overdue amount today" v={formatPaise(d.overdueAmount)} bad={d.overdueAmount > 0} />
                  <Row k="Advance collected (not yet due)" v={formatPaise(d.advance)} />
                </dl>
                <p className="mt-3 text-xs text-ink-faint">Advance is money received for installments falling after the period, so it is shown apart and does not count towards the collection percentage.</p>
              </Section>
            </div>
          )}
        </>
      )}
    </div>
  );
}
