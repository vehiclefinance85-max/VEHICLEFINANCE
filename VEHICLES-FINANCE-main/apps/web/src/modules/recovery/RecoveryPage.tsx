import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Download, Eye, Plus, Search } from "lucide-react";
import { RECOVERY_STATUSES, formatPaise, type RecoveryListRow, type RecoverySummary } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { DataTable, type Column } from "@/components/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { PAGE_SIZE, useServerList } from "@/hooks/useServerList";
import { ApiError, api, download } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDate } from "@/modules/customers/labels";
import { RecoveryBadge, recoveryLabel } from "./labels";

export function RecoveryPage() {
  const { can, branchId } = useAuth();
  const navigate = useNavigate();
  const list = useServerList<RecoveryListRow>("/recovery/cases", { key: "createdAt", dir: "desc" });
  const [summary, setSummary] = useState<RecoverySummary | null>(null);
  const canCreate = can("finance:create");

  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    api<RecoverySummary>("/recovery/cases/summary").then((s) => !cancelled && setSummary(s)).catch(() => !cancelled && setSummary(null));
    return () => { cancelled = true; };
  }, [branchId, list.rows]);

  const columns: Column<RecoveryListRow>[] = [
    { key: "caseNo", header: "Case No", sortable: true },
    { key: "accountNo", header: "Account", sortable: true, render: (r) => <Link to={`/finance/accounts/${r.accountId}`} className="text-navy-700 hover:underline">{r.accountNo}</Link> },
    { key: "customerName", header: "Customer", sortable: true },
    { key: "vehicle", header: "Vehicle", render: (r) => `${r.vehicleLabel} · ${r.registrationNo ?? ""}` },
    { key: "noticeDate", header: "Notice date", sortable: true, render: (r) => formatDate(r.noticeDate) },
    { key: "outstanding", header: "Outstanding", sortable: true, align: "right", render: (r) => formatPaise(r.outstanding) },
    { key: "status", header: "Status", sortable: true, render: (r) => <RecoveryBadge value={r.status} /> },
  ];

  const exportCsv = async () => {
    try { await download(`/recovery/cases/export?${list.exportQuery()}`, "vehicle-seizing.csv"); }
    catch (e) { list.setError(e instanceof ApiError ? e.message : "Could not export."); }
  };

  return (
    <div>
      <PageHeader
        title="Vehicle Seizing"
        description="Track recovery of a financed vehicle from notice to settlement. Each case belongs to one finance account; every step is recorded in its history, and seizing or releasing a vehicle updates the account's status."
        actions={
          <>
            {can("finance:export") && (
              <Button variant="secondary" onClick={() => void exportCsv()} disabled={!branchId}>
                <Download className="h-4 w-4" /> Export CSV
              </Button>
            )}
            {canCreate && (
              <Button onClick={() => navigate("/finance/recovery/new")} disabled={!branchId}>
                <Plus className="h-4 w-4" /> New recovery case
              </Button>
            )}
          </>
        }
      />
      {summary && (
        <div className="mb-3 flex flex-wrap gap-2" aria-label="Cases by status">
          {RECOVERY_STATUSES.filter((s) => summary[s.value] > 0).map((s) => (
            <button
              key={s.value}
              type="button"
              aria-pressed={list.status === s.value}
              onClick={() => list.setStatus(list.status === s.value ? "" : s.value)}
              className={cn("rounded border border-line bg-white px-3 py-1.5 text-xs font-medium text-ink-soft hover:bg-gray-50", list.status === s.value && "ring-2 ring-navy-600 ring-offset-1")}
            >
              {summary[s.value]} {s.label.toLowerCase()}
            </button>
          ))}
        </div>
      )}
      {list.error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{list.error}</p>}
      {!branchId ? (
        <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar to see its recovery cases.</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-ink-faint" aria-hidden />
              <input
                type="search"
                aria-label="Search recovery cases"
                placeholder="Case no, account no, customer or vehicle"
                value={list.search}
                onChange={(e) => list.setSearch(e.target.value)}
                className="h-8 w-[30rem] max-w-full rounded border border-line bg-white pl-8 pr-3 text-xs placeholder:text-ink-faint"
              />
            </div>
            <select aria-label="Filter by status" value={list.status} onChange={(e) => list.setStatus(e.target.value)} className="h-8 rounded border border-line bg-white px-2 text-xs">
              <option value="">All statuses</option>
              {RECOVERY_STATUSES.map((s) => <option key={s.value} value={s.value}>{recoveryLabel(s.value)}</option>)}
            </select>
          </div>
          <DataTable<RecoveryListRow>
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
                ? { title: "No matching cases", hint: "Try a different search or clear the filters." }
                : {
                    title: "No recovery cases",
                    hint: canCreate ? "Open a case from an overdue or defaulted finance account." : "No recovery cases have been opened in this branch.",
                    action: canCreate ? <Button className="mt-1" onClick={() => navigate("/finance/recovery/new")}><Plus className="h-4 w-4" /> New recovery case</Button> : undefined,
                  }
            }
            rowActions={(r) => (
              <Button variant="ghost" className="h-7 px-2" aria-label={`View ${r.caseNo}`} title="View" onClick={() => navigate(`/finance/recovery/${r.id}`)}>
                <Eye className="h-4 w-4" />
              </Button>
            )}
          />
        </>
      )}
    </div>
  );
}
