import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Download, Eye, Plus, Search } from "lucide-react";
import { PAYMENT_MODES, RECEIPT_STATUSES, formatPaise, type ReceiptListRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { DataTable, type Column } from "@/components/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { PAGE_SIZE, useServerList } from "@/hooks/useServerList";
import { ApiError, download } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";
import { ReceiptBadge, modeLabel } from "./labels";

export function ReceiptsPage() {
  const { can, branchId } = useAuth();
  const navigate = useNavigate();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [mode, setMode] = useState("");
  const list = useServerList<ReceiptListRow>("/transactions/receipts", { key: "receiptDate", dir: "desc" }, { from, to, mode });
  const canCreate = can("transactions:create");

  const columns: Column<ReceiptListRow>[] = [
    { key: "receiptNo", header: "Receipt No", sortable: true },
    { key: "receiptDate", header: "Date", sortable: true, render: (r) => formatDate(r.receiptDate) },
    { key: "accountNo", header: "Account", sortable: true },
    { key: "customerName", header: "Customer", sortable: true },
    { key: "paymentMode", header: "Mode", render: (r) => modeLabel(r.paymentMode) + (r.instrumentNo ? ` · ${r.instrumentNo}` : "") },
    { key: "collectedByName", header: "Collected by", render: (r) => r.collectedByName ?? "—" },
    { key: "amount", header: "Amount", sortable: true, align: "right", render: (r) => formatPaise(r.amount) },
    { key: "status", header: "Status", render: (r) => <ReceiptBadge value={r.status} /> },
  ];

  const exportCsv = async () => {
    try { await download(`/transactions/receipts/export?${list.exportQuery()}`, "receipts.csv"); }
    catch (e) { list.setError(e instanceof ApiError ? e.message : "Could not export."); }
  };

  const input = "h-8 rounded border border-line bg-white px-2 text-xs";
  return (
    <div>
      <PageHeader
        title="Receipts"
        description="Every payment received against a finance account. A receipt cannot be edited or deleted; a wrong one is reversed with a reason, and the reversal is kept on record."
        actions={
          <>
            {can("transactions:export") && <Button variant="secondary" onClick={() => void exportCsv()} disabled={!branchId}><Download className="h-4 w-4" /> Export CSV</Button>}
            {canCreate && <Button onClick={() => navigate("/transactions/receipts/new")} disabled={!branchId}><Plus className="h-4 w-4" /> New receipt</Button>}
          </>
        }
      />
      {list.error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{list.error}</p>}
      {!branchId ? (
        <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar to see its receipts.</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-ink-faint" aria-hidden />
              <input type="search" aria-label="Search receipts" placeholder="Receipt no, account, customer or cheque no" value={list.search} onChange={(e) => list.setSearch(e.target.value)} className={`${input} w-[24rem] max-w-full pl-8`} />
            </div>
            <label className="flex items-center gap-1 text-xs text-ink-soft">From <input type="date" aria-label="From date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={input} /></label>
            <label className="flex items-center gap-1 text-xs text-ink-soft">To <input type="date" aria-label="To date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={input} /></label>
            <select aria-label="Filter by payment mode" value={mode} onChange={(e) => setMode(e.target.value)} className={input}>
              <option value="">All modes</option>
              {PAYMENT_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
            <select aria-label="Filter by status" value={list.status} onChange={(e) => list.setStatus(e.target.value)} className={input}>
              <option value="">All statuses</option>
              {RECEIPT_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </div>
          <DataTable<ReceiptListRow>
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
            empty={list.filtered
              ? { title: "No matching receipts", hint: "Try a different search or clear the filters." }
              : { title: "No receipts yet", hint: canCreate ? "Record a payment received against a finance account." : "No receipts have been recorded in this branch." }}
            rowActions={(r) => (
              <Button variant="ghost" className="h-7 px-2" aria-label={`View ${r.receiptNo}`} title="View and print" onClick={() => navigate(`/transactions/receipts/${r.id}`)}>
                <Eye className="h-4 w-4" />
              </Button>
            )}
          />
        </>
      )}
    </div>
  );
}
