import { useEffect, useState } from "react";
import { formatPaise, type AgentPerformance } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { PageHeader } from "@/components/PageHeader";
import { ApiError, api } from "@/lib/api";
import { daysFromToday, todayIST } from "@/modules/transactions/labels";

interface Res { agents: AgentPerformance[]; totalCollected: number; totalReceipts: number }

export function AgentsPage() {
  const { branchId } = useAuth();
  const [from, setFrom] = useState(`${todayIST().slice(0, 8)}01`);
  const [to, setTo] = useState(todayIST());
  const [res, setRes] = useState<Res | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    api<Res>(`/collections/agents?from=${from}&to=${to}`)
      .then((r) => { if (!cancelled) { setRes(r); setError(null); } })
      .catch((e) => { if (!cancelled) { setRes(null); setError(e instanceof ApiError ? e.message : "Could not load."); } });
    return () => { cancelled = true; };
  }, [from, to, branchId]);

  const input = "h-8 rounded border border-line bg-white px-2 text-xs";
  return (
    <div className="max-w-3xl">
      <PageHeader title="Agent Performance" description="Money collected by each person who took payments in the period. Reversed receipts are not counted as collected." />
      {!branchId ? (
        <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar first.</p>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-ink-soft">From <input type="date" aria-label="From date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={input} /></label>
            <label className="flex items-center gap-1 text-xs text-ink-soft">To <input type="date" aria-label="To date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className={input} /></label>
            <button type="button" onClick={() => { setFrom(daysFromToday(-29)); setTo(todayIST()); }} className="h-8 rounded border border-line bg-white px-2.5 text-xs text-ink-soft hover:bg-gray-50">Last 30 days</button>
          </div>
          {error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{error}</p>}
          {res && (
            <div className="overflow-hidden rounded border border-line bg-white">
              <table className="w-full text-[13px]">
                <thead className="bg-gray-50 text-xs text-ink-soft">
                  <tr><th scope="col" className="px-4 py-2.5 text-left font-medium">Collector</th><th scope="col" className="px-4 py-2.5 text-right font-medium">Receipts</th><th scope="col" className="px-4 py-2.5 text-right font-medium">Collected</th><th scope="col" className="px-4 py-2.5 text-right font-medium">Reversed</th></tr>
                </thead>
                <tbody>
                  {res.agents.length === 0 && <tr><td colSpan={4} className="px-4 py-8 text-center text-ink-faint">No receipts were recorded in this period.</td></tr>}
                  {res.agents.map((a) => (
                    <tr key={a.userId} className="border-t border-line"><td className="px-4 py-2">{a.name}</td><td className="px-4 py-2 text-right tabular-nums">{a.receipts}</td><td className="px-4 py-2 text-right tabular-nums">{formatPaise(a.collected)}</td><td className="px-4 py-2 text-right tabular-nums">{a.reversed}</td></tr>
                  ))}
                </tbody>
                {res.agents.length > 0 && (
                  <tfoot><tr className="border-t border-line bg-gray-50 font-medium"><td className="px-4 py-2">Total</td><td className="px-4 py-2 text-right tabular-nums">{res.totalReceipts}</td><td className="px-4 py-2 text-right tabular-nums">{formatPaise(res.totalCollected)}</td><td /></tr></tfoot>
                )}
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
