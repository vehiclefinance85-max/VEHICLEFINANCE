import { useEffect, useState } from "react";
import { Download, Eye } from "lucide-react";
import type { AuditRow } from "@vfe/shared";
import { DataTable, type Column } from "@/components/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { PAGE_SIZE, useServerList } from "@/hooks/useServerList";
import { ApiError, api, download } from "@/lib/api";
import { actionLabel, dateTime } from "./labels";

const input = "h-8 rounded border border-line bg-white px-2 text-xs";
const flat = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : v === null || v === undefined ? {} : { value: v });
const show = (v: unknown): string => (v === undefined ? "—" : typeof v === "string" ? v : JSON.stringify(v));

export function AuditLogPage() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [userId, setUserId] = useState("");
  const [action, setAction] = useState("");
  const [entity, setEntity] = useState("");
  const [facets, setFacets] = useState<{ actions: string[]; entities: string[]; users: { id: string; name: string }[] }>({ actions: [], entities: [], users: [] });
  const [viewing, setViewing] = useState<AuditRow | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const list = useServerList<AuditRow>("/administration/audit", { key: "at", dir: "desc" }, { from, to, userId, action, entity });

  useEffect(() => { api<typeof facets>("/administration/audit/facets").then(setFacets).catch(() => undefined); }, []);

  const exportCsv = async (): Promise<void> => {
    setBusy(true); setExportError(null);
    try { await download(`/administration/audit?${list.exportQuery()}&format=csv`, `audit-log.csv`); }
    catch (e) { setExportError(e instanceof ApiError ? e.message : "Could not export."); } finally { setBusy(false); }
  };

  const columns: Column<AuditRow>[] = [
    { key: "at", header: "When", sortable: true, render: (r) => <span className="whitespace-nowrap">{dateTime(r.at)}</span> },
    { key: "user", header: "User", sortable: true, render: (r) => r.userName ?? <span className="text-ink-faint">System</span> },
    { key: "branch", header: "Branch", render: (r) => r.branchName ?? "—" },
    { key: "action", header: "Action", sortable: true, render: (r) => actionLabel(r.action) },
    { key: "entity", header: "Record type", sortable: true, render: (r) => r.entity.replace(/_/g, " ") },
    { key: "entityId", header: "Record", render: (r) => <span className="font-mono text-[11px]">{r.entityId ? (r.entityId.length > 14 ? `${r.entityId.slice(0, 8)}…` : r.entityId) : "—"}</span> },
    { key: "ip", header: "IP", render: (r) => r.ip ?? "—" },
  ];

  const diffKeys = viewing ? [...new Set([...Object.keys(flat(viewing.before)), ...Object.keys(flat(viewing.after))])] : [];
  return (
    <div>
      <PageHeader title="Audit Log" description="Every sign-in, change, reversal and export, with who did it and when. Entries can never be edited or deleted." actions={<Button variant="secondary" className="h-8 text-xs" loading={busy} disabled={list.total === 0} onClick={() => void exportCsv()}><Download className="h-4 w-4" /> CSV</Button>} />
      {list.error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{list.error}</p>}
      {exportError && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{exportError}</p>}
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <label className="text-xs text-ink-soft">From<input type="date" aria-label="From date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={`${input} mt-1 block`} /></label>
        <label className="text-xs text-ink-soft">To<input type="date" aria-label="To date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={`${input} mt-1 block`} /></label>
        <select aria-label="Filter by user" value={userId} onChange={(e) => setUserId(e.target.value)} className={input}><option value="">All users</option>{facets.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
        <select aria-label="Filter by action" value={action} onChange={(e) => setAction(e.target.value)} className={input}><option value="">All actions</option>{facets.actions.map((a) => <option key={a} value={a}>{actionLabel(a)}</option>)}</select>
        <select aria-label="Filter by record type" value={entity} onChange={(e) => setEntity(e.target.value)} className={input}><option value="">All record types</option>{facets.entities.map((a) => <option key={a} value={a}>{a.replace(/_/g, " ")}</option>)}</select>
        <input type="search" aria-label="Search audit log" placeholder="User, action or record id" value={list.search} onChange={(e) => list.setSearch(e.target.value)} className={`${input} ml-auto w-56`} />
      </div>
      <DataTable<AuditRow> columns={columns} rows={list.rows} rowKey={(r) => String(r.id)} loading={list.loading} total={list.total} page={list.page} pageSize={PAGE_SIZE} onPage={list.setPage} sort={list.sort} onSort={list.onSort}
        empty={{ title: "No entries", hint: "Nothing matches these filters." }}
        rowActions={(r) => <Button variant="ghost" className="h-7 px-2" aria-label={`View entry ${r.id}`} title="View details" onClick={() => setViewing(r)}><Eye className="h-4 w-4" /></Button>} />
      {viewing && (
        <Modal title={`${actionLabel(viewing.action)} · ${viewing.entity.replace(/_/g, " ")}`} onClose={() => setViewing(null)} footer={<Button variant="secondary" onClick={() => setViewing(null)}>Close</Button>}>
          <dl className="mb-3 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
            <dt className="text-ink-faint">When</dt><dd>{dateTime(viewing.at)}</dd>
            <dt className="text-ink-faint">User</dt><dd>{viewing.userName ?? "System"}</dd>
            <dt className="text-ink-faint">Branch</dt><dd>{viewing.branchName ?? "—"}</dd>
            <dt className="text-ink-faint">Record</dt><dd className="break-all font-mono">{viewing.entityId ?? "—"}</dd>
            <dt className="text-ink-faint">IP address</dt><dd>{viewing.ip ?? "—"}</dd>
          </dl>
          {diffKeys.length === 0 ? <p className="text-xs text-ink-faint">No details were recorded for this entry.</p> : (
            <table className="w-full text-xs" aria-label="Recorded values">
              <thead><tr className="border-b border-line text-left text-ink-faint"><th className="py-1 pr-2 font-medium">Field</th><th className="py-1 pr-2 font-medium">Before</th><th className="py-1 font-medium">After</th></tr></thead>
              <tbody>
                {diffKeys.map((k) => {
                  const b = flat(viewing.before)[k], a = flat(viewing.after)[k];
                  const changed = show(b) !== show(a);
                  return <tr key={k} className="border-b border-line/60 align-top"><td className="py-1 pr-2 font-medium">{k}</td><td className="break-all py-1 pr-2 text-ink-soft">{show(b)}</td><td className={`break-all py-1 ${changed ? "font-medium text-ink" : "text-ink-soft"}`}>{show(a)}</td></tr>;
                })}
              </tbody>
            </table>
          )}
        </Modal>
      )}
    </div>
  );
}
