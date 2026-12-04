import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Download, Eye, Plus, Search } from "lucide-react";
import { MANUAL_VOUCHER_TYPES, VOUCHER_TYPES, formatPaise, voucherTypeLabel, type VoucherListRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { DataTable, type Column } from "@/components/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { PAGE_SIZE, useServerList } from "@/hooks/useServerList";
import { ApiError, download } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";
import { VoucherBadge, dateInput, voucherPath } from "./labels";

export function VouchersPage() {
  const { can, branchId } = useAuth();
  const navigate = useNavigate();
  const [type, setType] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const list = useServerList<VoucherListRow>("/accounting/vouchers", { key: "voucherDate", dir: "desc" }, { type, from, to });
  const canCreate = can("accounting:create");

  const columns: Column<VoucherListRow>[] = [
    { key: "voucherNo", header: "Voucher No", sortable: true },
    { key: "voucherDate", header: "Date", sortable: true, render: (r) => formatDate(r.voucherDate) },
    { key: "voucherType", header: "Type", render: (r) => voucherTypeLabel(r.voucherType) },
    { key: "narration", header: "Narration", render: (r) => r.narration ?? "—" },
    { key: "total", header: "Amount", sortable: true, align: "right", render: (r) => formatPaise(r.total) },
    { key: "status", header: "Status", sortable: true, render: (r) => <VoucherBadge value={r.status} /> },
  ];
  const exportCsv = async () => {
    try { await download(`/accounting/vouchers/export?${list.exportQuery()}`, "vouchers.csv"); }
    catch (e) { list.setError(e instanceof ApiError ? e.message : "Could not export."); }
  };

  return (
    <div>
      <PageHeader
        title="Vouchers"
        description="Payment, receipt, journal and contra entries, together with the entries posted automatically for customer receipts. A voucher cannot be edited or deleted; a wrong one is reversed with a reason and stays on record."
        actions={
          <>
            {can("accounting:export") && <Button variant="secondary" onClick={() => void exportCsv()} disabled={!branchId}><Download className="h-4 w-4" /> Export CSV</Button>}
            {canCreate && (
              <span className="flex gap-2">
                {MANUAL_VOUCHER_TYPES.map((t) => (
                  <Button key={t} variant={t === "payment" ? "primary" : "secondary"} disabled={!branchId} onClick={() => navigate(`/transactions/vouchers/new?type=${t}`)}>
                    {t === "payment" && <Plus className="h-4 w-4" />} {voucherTypeLabel(t).replace(" Voucher", "").replace(" Entry", "")}
                  </Button>
                ))}
              </span>
            )}
          </>
        }
      />
      {list.error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{list.error}</p>}
      {!branchId ? (
        <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar to see its vouchers.</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-ink-faint" aria-hidden />
              <input type="search" aria-label="Search vouchers" placeholder="Voucher no or narration" value={list.search} onChange={(e) => list.setSearch(e.target.value)} className={`${dateInput} w-64 pl-8`} />
            </div>
            <label className="flex items-center gap-1 text-xs text-ink-soft">From <input type="date" aria-label="From date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={dateInput} /></label>
            <label className="flex items-center gap-1 text-xs text-ink-soft">To <input type="date" aria-label="To date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={dateInput} /></label>
            <select aria-label="Filter by voucher type" value={type} onChange={(e) => setType(e.target.value)} className={dateInput}><option value="">All types</option>{VOUCHER_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select>
            <select aria-label="Filter by status" value={list.status} onChange={(e) => list.setStatus(e.target.value)} className={dateInput}><option value="">All statuses</option><option value="posted">Posted</option><option value="reversed">Reversed</option></select>
          </div>
          <DataTable<VoucherListRow>
            columns={columns} rows={list.rows} rowKey={(r) => r.id} loading={list.loading} total={list.total} page={list.page} pageSize={PAGE_SIZE}
            onPage={list.setPage} sort={list.sort} onSort={list.onSort}
            empty={list.filtered || type || from || to ? { title: "No matching vouchers", hint: "Try a different search or clear the filters." } : { title: "No vouchers yet", hint: canCreate ? "Record a payment, receipt, journal or contra entry." : "Nothing has been posted in this branch." }}
            rowActions={(r) => <Button variant="ghost" className="h-7 px-2" aria-label={`View ${r.voucherNo}`} title="View and print" onClick={() => navigate(voucherPath(r.id))}><Eye className="h-4 w-4" /></Button>}
          />
        </>
      )}
    </div>
  );
}
