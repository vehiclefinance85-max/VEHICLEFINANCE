import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Download, Eye, Pencil, Plus, Search } from "lucide-react";
import { FINANCE_STATUSES, formatPaise, type FinanceListRow, type FinanceSummary } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { DataTable, type Column } from "@/components/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { PAGE_SIZE, useServerList } from "@/hooks/useServerList";
import { ApiError, api, download } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDate } from "@/modules/customers/labels";
import { FinanceStatusBadge } from "./labels";

export function FinancePage() {
  const { can, branchId } = useAuth();
  const navigate = useNavigate();
  const list = useServerList<FinanceListRow>("/finance/accounts", { key: "createdAt", dir: "desc" });
  const [params] = useSearchParams();
  const presetStatus = params.get("status") ?? "";
  const [summary, setSummary] = useState<FinanceSummary | null>(null);
  // Links such as "3 accounts waiting to be activated" on the dashboard arrive with the filter already chosen.
  useEffect(() => { if (FINANCE_STATUSES.some((s) => s.value === presetStatus)) list.setStatus(presetStatus); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const canCreate = can("finance:create");
  const canEdit = can("finance:edit");

  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    api<FinanceSummary>("/finance/accounts/summary")
      .then((s) => !cancelled && setSummary(s))
      .catch(() => !cancelled && setSummary(null));
    return () => {
      cancelled = true;
    };
  }, [branchId, list.rows]);

  const columns: Column<FinanceListRow>[] = [
    { key: "accountNo", header: "Account No", sortable: true },
    {
      key: "customerName",
      header: "Customer",
      sortable: true,
      render: (r) =>
        can("customers:view") ? (
          <Link to={`/customers/${r.customerId}`} className="text-navy-700 hover:underline">
            {r.customerName}
          </Link>
        ) : (
          r.customerName
        ),
    },
    { key: "vehicleNo", header: "Vehicle", sortable: true, render: (r) => `${r.vehicleLabel} · ${r.registrationNo ?? r.vehicleNo}` },
    { key: "financeDate", header: "Finance date", sortable: true, render: (r) => formatDate(r.financeDate) },
    { key: "financeAmount", header: "Finance amount", sortable: true, align: "right", render: (r) => formatPaise(r.financeAmount) },
    { key: "emi", header: "EMI", sortable: true, align: "right", render: (r) => formatPaise(r.emi) },
    {
      key: "nextDueDate",
      header: "Next due",
      sortable: true,
      render: (r) => (r.storedStatus === "pending" || r.storedStatus === "closed" ? <span className="text-ink-faint">—</span> : r.nextDueDate ? formatDate(r.nextDueDate) : <span className="text-ink-faint">Fully paid</span>),
    },
    { key: "status", header: "Status", sortable: true, render: (r) => <FinanceStatusBadge value={r.status} /> },
  ];

  const exportCsv = async () => {
    try {
      await download(`/finance/accounts/export?${list.exportQuery()}`, "finance-accounts.csv");
    } catch (e) {
      list.setError(e instanceof ApiError ? e.message : "Could not export.");
    }
  };

  const chip = (value: string, count: number, tone: string) => {
    const label = FINANCE_STATUSES.find((s) => s.value === value)?.label ?? value;
    return (
      <button
        key={value}
        type="button"
        onClick={() => list.setStatus(list.status === value ? "" : value)}
        aria-pressed={list.status === value}
        className={cn("rounded border px-3 py-1.5 text-xs font-medium", tone, list.status === value ? "ring-2 ring-navy-600 ring-offset-1" : "hover:brightness-95")}
      >
        {count} {label.toLowerCase()}
      </button>
    );
  };

  return (
    <div>
      <PageHeader
        title="Finance Accounts"
        description="A finance account ties a customer and a vehicle to the agreed amount, interest and installment schedule. Create an account, then activate it to start collecting. Once active, its amounts and schedule are locked."
        actions={
          <>
            {can("finance:export") && (
              <Button variant="secondary" onClick={() => void exportCsv()} disabled={!branchId}>
                <Download className="h-4 w-4" /> Export CSV
              </Button>
            )}
            {canCreate && (
              <Button onClick={() => navigate("/finance/accounts/new")} disabled={!branchId}>
                <Plus className="h-4 w-4" /> New finance account
              </Button>
            )}
          </>
        }
      />

      {summary && (
        <div className="mb-3 space-y-2">
          <div className="flex flex-wrap items-center gap-2" aria-label="Accounts by status">
            {summary.overdue > 0 && chip("overdue", summary.overdue, "border-bad/30 bg-bad-bg text-bad")}
            {summary.defaulted > 0 && chip("defaulted", summary.defaulted, "border-bad/30 bg-bad-bg text-bad")}
            {summary.seized > 0 && chip("seized", summary.seized, "border-warn/30 bg-warn-bg text-warn")}
            {summary.active > 0 && chip("active", summary.active, "border-ok/30 bg-ok-bg text-ok")}
            {summary.pending > 0 && chip("pending", summary.pending, "border-line bg-white text-ink-soft")}
            {summary.closed > 0 && chip("closed", summary.closed, "border-line bg-white text-ink-soft")}
          </div>
          {summary.outstanding > 0 && (
            <p className="text-xs text-ink-soft">
              Outstanding on open accounts <span className="font-medium text-ink">{formatPaise(summary.outstanding)}</span>
              {summary.overdueAmount > 0 && (
                <>
                  {" "}· Overdue now <span className="font-medium text-bad">{formatPaise(summary.overdueAmount)}</span>
                </>
              )}
            </p>
          )}
        </div>
      )}

      {list.error && (
        <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">
          {list.error}
        </p>
      )}

      {!branchId ? (
        <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar to see its finance accounts.</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-ink-faint" aria-hidden />
              <input
                type="search"
                aria-label="Search finance accounts"
                placeholder="Account no, customer, customer no or vehicle"
                value={list.search}
                onChange={(e) => list.setSearch(e.target.value)}
                className="h-8 w-[30rem] max-w-full rounded border border-line bg-white pl-8 pr-3 text-xs placeholder:text-ink-faint"
              />
            </div>
            <select aria-label="Filter by status" value={list.status} onChange={(e) => list.setStatus(e.target.value)} className="h-8 rounded border border-line bg-white px-2 text-xs">
              <option value="">All statuses</option>
              {FINANCE_STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>

          <DataTable<FinanceListRow>
            columns={columns}
            rows={list.rows}
            rowKey={(r) => r.id}
            loading={list.loading}
            total={list.total}
            page={list.page}
            pageSize={PAGE_SIZE}
            onPage={list.setPage}
            sort={list.sort}
            onSort={list.onSort}
            empty={
              list.filtered
                ? { title: "No matching accounts", hint: "Try a different search or clear the filters." }
                : {
                    title: "No finance accounts yet",
                    hint: canCreate ? "Create the first account to generate an installment schedule." : "No finance accounts have been created in this branch.",
                    action: canCreate ? (
                      <Button className="mt-1" onClick={() => navigate("/finance/accounts/new")}>
                        <Plus className="h-4 w-4" /> New finance account
                      </Button>
                    ) : undefined,
                  }
            }
            rowActions={(r) => (
              <span className="inline-flex gap-1">
                <Button variant="ghost" className="h-7 px-2" aria-label={`View ${r.accountNo}`} title="View" onClick={() => navigate(`/finance/accounts/${r.id}`)}>
                  <Eye className="h-4 w-4" />
                </Button>
                {canEdit && r.storedStatus === "pending" && (
                  <Button variant="ghost" className="h-7 px-2" aria-label={`Edit ${r.accountNo}`} title="Edit" onClick={() => navigate(`/finance/accounts/${r.id}/edit`)}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                )}
              </span>
            )}
          />
        </>
      )}
    </div>
  );
}
