import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { formatPaise, type DashboardData } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { PageHeader } from "@/components/PageHeader";
import { Section } from "@/components/Section";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDate } from "@/modules/customers/labels";
import { daysFromToday, modeLabel, todayIST } from "@/modules/transactions/labels";

function Stat({ label, value, sub, to, bad }: { label: string; value: string; sub?: string | undefined; to?: string | undefined; bad?: boolean | undefined }) {
  const body = (
    <div className={cn("h-full rounded border border-line bg-white p-4", to && "hover:border-gray-300")}>
      <p className="text-xs text-ink-faint">{label}</p>
      <p className={cn("mt-1 text-lg font-semibold tabular-nums", bad && "text-bad")}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-ink-soft">{sub}</p>}
    </div>
  );
  return to ? <Link to={to} className="block">{body}</Link> : body;
}

/** 30 days of collections as plain SVG bars; the figures are also readable from each bar's title. */
function Trend({ points, by }: { points: { date: string; amount: number }[]; by: "day" | "month" }) {
  const max = Math.max(1, ...points.map((p) => p.amount));
  const W = 600, H = 140, gap = 3, bw = (W - gap * (points.length - 1)) / points.length;
  const total = points.reduce((s, p) => s + p.amount, 0);
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label={`Collections by ${by}, ${formatPaise(total)} in total`} className="h-44 w-full">
        <line x1="0" x2={W} y1={H} y2={H} stroke="#e2e5ea" />
        {points.map((p, i) => {
          const h = p.amount === 0 ? 0 : Math.max(2, (p.amount / max) * (H - 8));
          return (
            <rect key={p.date} x={i * (bw + gap)} y={H - h} width={bw} height={h} rx="1.5" fill="#1e3a5f">
              <title>{`${by === "month" ? new Date(`${p.date}T00:00:00Z`).toLocaleString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" }) : formatDate(p.date)}: ${formatPaise(p.amount)}`}</title>
            </rect>
          );
        })}
        <text x="0" y={H + 14} fontSize="10" fill="#6b7280">{formatDate(points[0]!.date)}</text>
        <text x={W} y={H + 14} fontSize="10" fill="#6b7280" textAnchor="end">{formatDate(points[points.length - 1]!.date)}</text>
      </svg>
      <figcaption className="text-xs text-ink-soft">Highest {by} {formatPaise(max === 1 && total === 0 ? 0 : max)} · {formatPaise(total)} in total</figcaption>
    </figure>
  );
}

type Preset = "today" | "week" | "month" | "fy" | "30d" | "custom";
const PRESETS: { id: Preset; label: string }[] = [
  { id: "today", label: "Today" }, { id: "week", label: "This week" }, { id: "month", label: "This month" },
  { id: "fy", label: "This financial year" }, { id: "30d", label: "Last 30 days" }, { id: "custom", label: "Custom range" },
];
/** The date range for a preset, in Indian dates. Weeks start on Monday; the financial year starts on 1 April. */
function rangeOf(p: Exclude<Preset, "custom">): [string, string] {
  const t = todayIST();
  const [y, m, d] = t.split("-").map(Number) as [number, number, number];
  if (p === "today") return [t, t];
  if (p === "week") { const dow = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; return [daysFromToday(-dow), t]; }
  if (p === "month") return [`${t.slice(0, 8)}01`, t];
  if (p === "fy") return [`${m >= 4 ? y : y - 1}-04-01`, t];
  return [daysFromToday(-29), t];
}

export function DashboardPage() {
  const { branchId, user } = useAuth();
  const [d, setD] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preset, setPreset] = useState<Preset>("30d");
  const [custom, setCustom] = useState<[string, string]>(() => rangeOf("30d"));
  const [from, to] = preset === "custom" ? custom : rangeOf(preset);

  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    api<DashboardData>(`/dashboard?from=${from}&to=${to}`)
      .then((r) => { if (!cancelled) { setD(r); setError(null); } })
      .catch((e) => !cancelled && setError(e instanceof ApiError ? e.message : "Could not load the dashboard."));
    return () => { cancelled = true; };
  }, [branchId, from, to]);

  if (!branchId) {
    return (
      <div>
        <PageHeader title="Dashboard" description="The position of one branch at a glance." />
        <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar to see its dashboard.</p>
      </div>
    );
  }

  const alerts: { text: string; to: string }[] = [];
  if (d?.vehicles?.insuranceExpired) alerts.push({ text: `${d.vehicles.insuranceExpired} vehicles with expired insurance`, to: "/vehicles?insurance=expired" });
  if (d?.vehicles?.insuranceDueSoon) alerts.push({ text: `${d.vehicles.insuranceDueSoon} vehicles with insurance due within 30 days`, to: "/vehicles?insurance=due_soon" });
  if (d?.recovery?.open) alerts.push({ text: `${d.recovery.open} open recovery cases (${d.recovery.seized} with the vehicle seized)`, to: "/finance/recovery" });
  if (d?.portfolio?.pendingAccounts) alerts.push({ text: `${d.portfolio.pendingAccounts} finance accounts waiting to be activated`, to: "/finance/accounts?status=pending" });

  const c = d?.collections;
  const p = d?.portfolio;
  return (
    <div>
      <PageHeader title="Dashboard" description={`Branch position${d ? ` as on ${formatDate(d.asOf)}` : ""}${user ? `, for ${user.fullName}` : ""}.`} />
      {error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{error}</p>}
      {!d && !error && <p className="text-ink-faint">Loading…</p>}
      {d && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Date range">
            {PRESETS.map((o) => (
              <button key={o.id} type="button" aria-pressed={preset === o.id} onClick={() => { if (o.id === "custom") setCustom([from, to]); setPreset(o.id); }}
                className={cn("h-8 rounded border px-2.5 text-xs", preset === o.id ? "border-navy-700 bg-navy-700 text-white" : "border-line bg-white text-ink-soft hover:bg-gray-50")}>{o.label}</button>
            ))}
            {preset === "custom" && (
              <>
                <label className="flex items-center gap-1 text-xs text-ink-soft">From <input type="date" aria-label="From date" value={custom[0]} max={custom[1]} onChange={(e) => e.target.value && setCustom([e.target.value, custom[1]])} className="h-8 rounded border border-line bg-white px-2 text-xs" /></label>
                <label className="flex items-center gap-1 text-xs text-ink-soft">To <input type="date" aria-label="To date" value={custom[1]} min={custom[0]} max={todayIST()} onChange={(e) => e.target.value && setCustom([custom[0], e.target.value])} className="h-8 rounded border border-line bg-white px-2 text-xs" /></label>
              </>
            )}
            <span className="text-xs text-ink-faint">{formatDate(d.period.from)} to {formatDate(d.period.to)}</span>
          </div>
          {(p || c) && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {p && <Stat label="Outstanding on live accounts" value={formatPaise(p.outstanding)} sub={`${p.activeAccounts + p.defaultedAccounts + p.seizedAccounts} live accounts · ${formatPaise(p.financed)} financed`} to="/finance/accounts" />}
              {c && <Stat label="Collected today" value={formatPaise(c.collectedToday)} sub={`${c.receiptsToday} receipts · due today ${formatPaise(c.dueToday)}`} to="/collections/due" />}
              {c && <Stat label="Overdue" value={formatPaise(c.overdue)} sub={`${c.overdueAccounts} accounts`} to="/collections/due" bad={c.overdue > 0} />}
              {c && <Stat label="Collected this month" value={formatPaise(c.collectedMonth)} to="/collections/demand" />}
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Selected period">
            {d.period.collected !== undefined && <Stat label="Collected in the period" value={formatPaise(d.period.collected)} sub={`${d.period.receipts ?? 0} receipts`} />}
            {d.period.disbursed !== undefined && <Stat label="Finance disbursed in the period" value={formatPaise(d.period.disbursed)} sub={`${d.period.disbursedAccounts ?? 0} accounts activated`} />}
            {d.period.newCustomers !== undefined && <Stat label="New customers in the period" value={String(d.period.newCustomers)} to="/customers" />}
          </div>
          <div className="grid gap-5 lg:grid-cols-3">
            {c && <div className="lg:col-span-2"><Section title={`Collections, ${preset === "custom" ? "selected range" : (PRESETS.find((o) => o.id === preset)?.label ?? "").toLowerCase()}`}><Trend points={c.trend} by={c.trendBy} /></Section></div>}
            <Section title="Needs attention">
              {alerts.length === 0 ? <p className="text-[13px] text-ink-soft">Nothing needs attention right now.</p> : (
                <ul className="space-y-2 text-[13px]">
                  {alerts.map((a) => <li key={a.text}><Link to={a.to} className="text-navy-700 hover:underline">{a.text}</Link></li>)}
                </ul>
              )}
              <dl className="mt-4 grid grid-cols-2 gap-2 border-t border-line pt-3 text-xs">
                {d.customers && <div><dt className="text-ink-faint">Customers</dt><dd className="text-sm font-medium tabular-nums">{d.customers.total}</dd></div>}
                {d.vehicles && <div><dt className="text-ink-faint">Vehicles</dt><dd className="text-sm font-medium tabular-nums">{d.vehicles.total}</dd></div>}
                {p && <div><dt className="text-ink-faint">Defaulted accounts</dt><dd className="text-sm font-medium tabular-nums">{p.defaultedAccounts}</dd></div>}
                {p && <div><dt className="text-ink-faint">Seized accounts</dt><dd className="text-sm font-medium tabular-nums">{p.seizedAccounts}</dd></div>}
              </dl>
            </Section>
          </div>
          {c && (
            <div className="grid gap-5 lg:grid-cols-2">
              <Section title="Largest overdue accounts">
                {c.topOverdue.length === 0 ? <p className="text-[13px] text-ink-soft">No overdue accounts.</p> : (
                  <table className="w-full text-[13px]">
                    <thead className="text-xs text-ink-soft"><tr><th scope="col" className="py-1 text-left font-medium">Account</th><th scope="col" className="py-1 text-right font-medium">Overdue</th><th scope="col" className="py-1 text-right font-medium">Oldest</th></tr></thead>
                    <tbody>
                      {c.topOverdue.map((o) => (
                        <tr key={o.accountId} className="border-t border-line">
                          <td className="py-1.5"><Link className="text-navy-700 hover:underline" to={`/finance/accounts/${o.accountId}`}>{o.accountNo}</Link> <span className="text-ink-faint">{o.customerName}</span></td>
                          <td className="py-1.5 text-right tabular-nums text-bad">{formatPaise(o.overdue)}</td>
                          <td className="py-1.5 text-right tabular-nums">{o.oldestDays} days</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Section>
              <Section title="Falling due in the next 7 days">
                {c.upcoming.length === 0 ? <p className="text-[13px] text-ink-soft">No installments fall due in the next 7 days.</p> : (
                  <table className="w-full text-[13px]">
                    <thead className="text-xs text-ink-soft"><tr><th scope="col" className="py-1 text-left font-medium">Account</th><th scope="col" className="py-1 text-left font-medium">Due</th><th scope="col" className="py-1 text-right font-medium">Amount</th></tr></thead>
                    <tbody>
                      {c.upcoming.map((u) => (
                        <tr key={`${u.accountId}-${u.dueDate}`} className="border-t border-line">
                          <td className="py-1.5"><Link className="text-navy-700 hover:underline" to={`/finance/accounts/${u.accountId}`}>{u.accountNo}</Link> <span className="text-ink-faint">{u.customerName}</span></td>
                          <td className="py-1.5">{formatDate(u.dueDate)}</td>
                          <td className="py-1.5 text-right tabular-nums">{formatPaise(u.remaining)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Section>
              <Section title="Latest receipts">
                {c.recentReceipts.length === 0 ? <p className="text-[13px] text-ink-soft">No receipts yet.</p> : (
                  <table className="w-full text-[13px]">
                    <thead className="text-xs text-ink-soft"><tr><th scope="col" className="py-1 text-left font-medium">Receipt</th><th scope="col" className="py-1 text-left font-medium">Customer</th><th scope="col" className="py-1 text-right font-medium">Amount</th></tr></thead>
                    <tbody>
                      {c.recentReceipts.map((r) => (
                        <tr key={r.id} className="border-t border-line">
                          <td className="py-1.5"><Link className="text-navy-700 hover:underline" to={`/transactions/receipts/${r.id}`}>{r.receiptNo}</Link> <span className="text-xs text-ink-faint">{formatDate(r.receiptDate)}</span></td>
                          <td className="py-1.5">{r.customerName} <span className="text-xs text-ink-faint">{modeLabel(r.paymentMode)}</span></td>
                          <td className="py-1.5 text-right tabular-nums">{formatPaise(r.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Section>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
