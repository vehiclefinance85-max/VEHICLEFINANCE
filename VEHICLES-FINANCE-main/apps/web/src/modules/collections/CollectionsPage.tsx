import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Download, Search, WalletCards } from "lucide-react";
import { formatPaise, type CollectionOverview, type DueRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { DataTable, type Column } from "@/components/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { PAGE_SIZE, useServerList } from "@/hooks/useServerList";
import { ApiError, api, download } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDate } from "@/modules/customers/labels";
import { daysFromToday } from "@/modules/transactions/labels";

type View = "due" | "overdue" | "upcoming";

export function CollectionsPage() {
  const { can, branchId } = useAuth();
  const navigate = useNavigate();
  const [view, setView] = useState<View>("due");
  const [ov, setOv] = useState<CollectionOverview | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const filters: Record<string, string> =
    view === "overdue" ? { overdueOnly: "true" } : view === "upcoming" ? { to: daysFromToday(7) } : {};
  const list = useServerList<DueRow>("/collections/due-list", { key: "dueDate", dir: "asc" }, filters);
  const canCollect = can("transactions:create");

  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    api<CollectionOverview>("/collections/overview").then((o) => !cancelled && setOv(o)).catch(() => !cancelled && setOv(null));
    return () => { cancelled = true; };
  }, [branchId]);

  // The due-list endpoint also reports the total still to collect for the current filters.
  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    const q = new URLSearchParams(list.exportQuery());
    q.set("pageSize", "1");
    api<{ totalRemaining: number }>(`/collections/due-list?${q}`).then((r) => !cancelled && setTotal(r.totalRemaining)).catch(() => !cancelled && setTotal(null));
    return () => { cancelled = true; };
  }, [branchId, list.rows, list.search, view]); // eslint-disable-line react-hooks/exhaustive-deps

  const columns: Column<DueRow>[] = [
    { key: "dueDate", header: "Due date", sortable: true, render: (r) => formatDate(r.dueDate) },
    { key: "accountNo", header: "Account", sortable: true, render: (r) => <Link className="text-navy-700 hover:underline" to={`/finance/accounts/${r.accountId}`}>{r.accountNo}</Link> },
    { key: "customerName", header: "Customer", sortable: true, render: (r) => <span>{r.customerName}{r.mobile && <span className="ml-2 text-xs text-ink-faint">{r.mobile}</span>}</span> },
    { key: "vehicleLabel", header: "Vehicle" },
    { key: "seq", header: "Inst.", align: "right" },
    { key: "remaining", header: "To collect", sortable: true, align: "right", render: (r) => formatPaise(r.remaining) },
    { key: "daysOverdue", header: "Overdue", sortable: true, align: "right", render: (r) => (r.daysOverdue > 0 ? <span className="text-bad">{r.daysOverdue} days</span> : "Due today") },
  ];

  const exportCsv = async () => {
    try { await download(`/collections/due-list/export?${list.exportQuery()}`, "due-list.csv"); }
    catch (e) { list.setError(e instanceof ApiError ? e.message : "Could not export."); }
  };

  const Card = ({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "bad" }) => (
    <div className="rounded border border-line bg-white p-4">
      <p className="text-xs text-ink-faint">{label}</p>
      <p className={cn("mt-1 text-lg font-semibold tabular-nums", tone === "bad" && "text-bad")}>{value}</p>
      {sub && <p className="text-xs text-ink-soft">{sub}</p>}
    </div>
  );

  const tabs: { id: View; label: string; hint: string }[] = [
    { id: "due", label: "Due now", hint: "Everything due up to today" },
    { id: "overdue", label: "Overdue", hint: "Due before today" },
    { id: "upcoming", label: "Next 7 days", hint: "Including what is coming up" },
  ];

  return (
    <div>
      <PageHeader
        title="Collections"
        description="What has been collected today, what is still to collect and what is overdue. Open a row's account to see its schedule, or collect against it directly."
        actions={
          <>
            {can("collections:export") && <Button variant="secondary" onClick={() => void exportCsv()} disabled={!branchId}><Download className="h-4 w-4" /> Export CSV</Button>}
            {canCollect && <Button onClick={() => navigate("/transactions/receipts/new")} disabled={!branchId}><WalletCards className="h-4 w-4" /> Collect payment</Button>}
          </>
        }
      />
      {!branchId ? (
        <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar to see its collections.</p>
      ) : (
        <>
          {ov && (
            <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Card label="Collected today" value={formatPaise(ov.collectedToday)} sub={`${ov.receiptsToday} receipts`} />
              <Card label="Still due today" value={formatPaise(ov.dueToday)} sub={`${ov.dueTodayCount} installments`} />
              <Card label="Overdue" value={formatPaise(ov.overdue)} sub={`${ov.overdueCount} installments · ${ov.overdueAccounts} accounts`} {...(ov.overdue > 0 ? { tone: "bad" as const } : {})} />
              <Card label="Collected this month" value={formatPaise(ov.monthCollected)} sub={`Next 7 days: ${formatPaise(ov.upcoming7)} due`} />
            </div>
          )}
          {list.error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{list.error}</p>}
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div role="tablist" aria-label="Collection view" className="flex rounded border border-line bg-white p-0.5">
              {tabs.map((t) => (
                <button key={t.id} role="tab" aria-selected={view === t.id} title={t.hint} type="button" onClick={() => setView(t.id)}
                  className={cn("rounded px-3 py-1 text-xs font-medium", view === t.id ? "bg-navy-700 text-white" : "text-ink-soft hover:bg-gray-50")}>
                  {t.label}
                </button>
              ))}
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-ink-faint" aria-hidden />
              <input type="search" aria-label="Search due list" placeholder="Account, customer, mobile or vehicle" value={list.search} onChange={(e) => list.setSearch(e.target.value)} className="h-8 w-80 max-w-full rounded border border-line bg-white pl-8 pr-3 text-xs" />
            </div>
            {total !== null && <p className="ml-auto text-xs text-ink-soft">To collect in this list: <b className="tabular-nums text-ink">{formatPaise(total)}</b></p>}
          </div>
          <DataTable<DueRow>
            columns={columns}
            rows={list.rows}
            rowKey={(r) => r.installmentId}
            loading={list.loading}
            total={list.total}
            page={list.page}
            pageSize={PAGE_SIZE}
            onPage={list.setPage}
            sort={list.sort}
            onSort={list.onSort}
            empty={list.filtered || view !== "due" ? { title: "Nothing to collect here", hint: "No installments match this view." } : { title: "Nothing due", hint: "No installments are due or overdue in this branch." }}
            rowActions={canCollect ? (r) => (
              <Button variant="secondary" className="h-7 px-2 text-xs" onClick={() => navigate(`/transactions/receipts/new?accountId=${r.accountId}`)}>Collect</Button>
            ) : undefined}
          />
        </>
      )}
    </div>
  );
}
