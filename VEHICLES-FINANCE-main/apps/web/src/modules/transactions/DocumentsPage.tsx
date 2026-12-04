import { useState } from "react";
import { Link } from "react-router-dom";
import { Download, Search } from "lucide-react";
import { DOCUMENT_CATEGORIES, DOCUMENT_ENTITIES, DOCUMENT_ENTITY_KEYS, type DocumentEntity, type DocumentRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { DataTable, type Column } from "@/components/DataTable";
import { DocIcon, categoryLabel, downloadDocument, formatSize } from "@/components/DocumentsPanel";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { PAGE_SIZE, useServerList } from "@/hooks/useServerList";
import { ApiError } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";

export const recordPath = (t: DocumentEntity, id: string): string =>
  ({ customer: `/customers/${id}`, vehicle: `/vehicles/${id}`, finance_account: `/finance/accounts/${id}`, recovery_case: `/finance/recovery/${id}` })[t];

export function DocumentsPage() {
  const { branchId } = useAuth();
  const [entityType, setEntityType] = useState("");
  const [category, setCategory] = useState("");
  const [includeVoided, setIncludeVoided] = useState(false);
  const list = useServerList<DocumentRow>("/documents", { key: "uploadedAt", dir: "desc" }, { entityType, category, includeVoided: includeVoided ? "true" : "" });

  const columns: Column<DocumentRow>[] = [
    { key: "title", header: "Document", render: (d) => (
      <span className="flex items-center gap-2"><DocIcon mime={d.mimeType} /><span className={d.voidedAt ? "text-ink-faint line-through" : ""}>{d.title}</span>{d.voidedAt && <span className="text-xs text-bad" title={d.voidReason ?? ""}>Voided</span>}</span>
    ) },
    { key: "category", header: "Category", render: (d) => categoryLabel(d.category) },
    { key: "entity", header: "Attached to", render: (d) => (
      <Link className="text-primary hover:underline" to={recordPath(d.entityType, d.entityId)}>{DOCUMENT_ENTITIES[d.entityType].label}: {d.entityLabel}</Link>
    ) },
    { key: "size", header: "Size", render: (d) => formatSize(d.sizeBytes) },
    { key: "uploadedAt", header: "Uploaded", render: (d) => formatDate(d.uploadedAt.slice(0, 10)) },
    { key: "by", header: "By", render: (d) => d.uploadedByName ?? "—" },
  ];
  const input = "h-8 rounded border border-line bg-white px-2 text-xs";
  return (
    <div>
      <PageHeader title="Documents" description="Every document uploaded in this branch. To add one, open the customer, vehicle, finance account or recovery case it belongs to." />
      {list.error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{list.error}</p>}
      {!branchId ? (
        <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar to see its documents.</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-ink-faint" aria-hidden />
              <input type="search" aria-label="Search documents" placeholder="Title, file name or record" value={list.search} onChange={(e) => list.setSearch(e.target.value)} className={`${input} w-[20rem] max-w-full pl-8`} />
            </div>
            <select aria-label="Filter by record type" value={entityType} onChange={(e) => setEntityType(e.target.value)} className={input}>
              <option value="">All records</option>
              {DOCUMENT_ENTITY_KEYS.map((k) => <option key={k} value={k}>{DOCUMENT_ENTITIES[k].label}</option>)}
            </select>
            <select aria-label="Filter by category" value={category} onChange={(e) => setCategory(e.target.value)} className={input}>
              <option value="">All categories</option>
              {DOCUMENT_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            <label className="flex items-center gap-1.5 text-xs text-ink-soft"><input type="checkbox" checked={includeVoided} onChange={(e) => setIncludeVoided(e.target.checked)} /> Show voided</label>
          </div>
          <DataTable<DocumentRow>
            columns={columns} rows={list.rows} rowKey={(d) => d.id} loading={list.loading} total={list.total} page={list.page} pageSize={PAGE_SIZE}
            onPage={list.setPage} sort={list.sort} onSort={list.onSort}
            empty={list.filtered ? { title: "No matching documents", hint: "Try a different search or clear the filters." } : { title: "No documents yet", hint: "Documents attached to customers, vehicles, accounts and cases appear here." }}
            rowActions={(d) => (
              <Button variant="ghost" className="h-7 px-2" aria-label={`Download ${d.title}`} title="Download" onClick={() => void downloadDocument(d).catch((e) => list.setError(e instanceof ApiError ? e.message : "Could not download the file."))}>
                <Download className="h-4 w-4" />
              </Button>
            )}
          />
        </>
      )}
    </div>
  );
}
