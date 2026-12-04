import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { Download, Eye, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { resourceBySlug, type ListResponse, type ResourceSpec } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { DataTable, type Column } from "@/components/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { ApiError, api, download } from "@/lib/api";
import { cn } from "@/lib/cn";
import { RecordForm } from "./RecordForm";

type Row = Record<string, unknown> & { id: string };

function StatusBadge({ value }: { value: unknown }) {
  const active = value === "active";
  return (
    <span className={cn("inline-block rounded px-2 py-0.5 text-xs font-medium", active ? "bg-ok-bg text-ok" : "bg-gray-100 text-ink-soft")}>
      {active ? "Active" : "Inactive"}
    </span>
  );
}

export function MasterResourcePage() {
  const { slug } = useParams();
  const spec = slug ? resourceBySlug(slug) : undefined;
  if (!spec) return <PageHeader title="Not found" description="This list does not exist." />;
  // Remount on slug change so search, sort and page state reset cleanly.
  return <ResourceView key={spec.slug} spec={spec} />;
}

function ResourceView({ spec }: { spec: ResourceSpec }) {
  const { can, branchId } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [status, setStatus] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" }>({ key: spec.defaultSort, dir: "asc" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<{ record: Row | null } | null>(null);
  const [viewing, setViewing] = useState<Row | null>(null);
  const [deleting, setDeleting] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  const pageSize = 25;
  const needsBranch = spec.scope === "branch" && !branchId;
  const hasStatus = spec.fields.some((f) => f.key === "status");

  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const query = useMemo(() => {
    const p = new URLSearchParams({ page: String(page), pageSize: String(pageSize), sort: sort.key, dir: sort.dir });
    if (debounced) p.set("search", debounced);
    if (status) p.set("status", status);
    return p;
  }, [page, sort, debounced, status]);

  useEffect(() => {
    if (needsBranch) return;
    let cancelled = false;
    setLoading(true);
    api<ListResponse>(`/master/${spec.slug}?${query}`)
      .then((r) => {
        if (cancelled) return;
        setRows(r.rows as Row[]);
        setTotal(r.total);
        setError(null);
      })
      .catch((e) => !cancelled && setError(e instanceof ApiError ? e.message : "Could not load records."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [spec.slug, query, reload, branchId, needsBranch]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const columns: Column<Row>[] = spec.fields
    .filter((f) => f.list)
    .map((f) => ({
      key: f.key,
      header: f.label,
      sortable: true,
      align: f.type === "number" ? "right" : "left",
      render: f.key === "status" ? (r: Row) => <StatusBadge value={r.status} /> : (r: Row) => String(r[f.key] ?? "—"),
    }));

  const canCreate = can(`${spec.module}:create`);
  const canEdit = can(`${spec.module}:edit`);
  const canDelete = spec.allowDelete && can(`${spec.module}:delete`);
  const canExport = can(`${spec.module}:export`);

  const onSort = useCallback((key: string) => {
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
    setPage(1);
  }, []);

  const doDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api(`/master/${spec.slug}/${deleting.id}`, { method: "DELETE" });
      setNotice(`${spec.label} deleted.`);
      setDeleting(null);
      // Step back a page if that was the last row on it.
      if (rows.length === 1 && page > 1) setPage(page - 1);
      else setReload((n) => n + 1);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not delete the record.");
      setDeleting(null);
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = async () => {
    const p = new URLSearchParams(query);
    p.delete("page");
    p.delete("pageSize");
    try {
      await download(`/master/${spec.slug}/export?${p}`, `${spec.slug}.csv`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not export.");
    }
  };

  return (
    <div>
      <PageHeader
        title={spec.plural}
        description={spec.description}
        actions={
          <>
            {canExport && (
              <Button variant="secondary" onClick={() => void exportCsv()} disabled={needsBranch}>
                <Download className="h-4 w-4" /> Export CSV
              </Button>
            )}
            {canCreate && (
              <Button onClick={() => setForm({ record: null })} disabled={needsBranch}>
                <Plus className="h-4 w-4" /> New {spec.label.toLowerCase()}
              </Button>
            )}
          </>
        }
      />

      {notice && (
        <p role="status" className="mb-3 rounded bg-ok-bg px-3 py-2 text-xs text-ok">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">
          {error}
        </p>
      )}

      {needsBranch ? (
        <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar to see its {spec.plural.toLowerCase()}.</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-ink-faint" aria-hidden />
              <input
                type="search"
                aria-label={`Search ${spec.plural.toLowerCase()}`}
                placeholder="Search…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-8 w-64 rounded border border-line bg-white pl-8 pr-3 text-xs placeholder:text-ink-faint"
              />
            </div>
            {hasStatus && (
              <select
                aria-label="Filter by status"
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value);
                  setPage(1);
                }}
                className="h-8 rounded border border-line bg-white px-2 text-xs"
              >
                <option value="">All statuses</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            )}
          </div>

          <DataTable<Row>
            columns={columns}
            rows={rows}
            rowKey={(r) => r.id}
            loading={loading}
            total={total}
            page={page}
            pageSize={pageSize}
            onPage={setPage}
            sort={sort}
            onSort={onSort}
            empty={
              debounced || status
                ? { title: "No matching records", hint: "Try a different search or clear the filters." }
                : {
                    title: `No ${spec.plural.toLowerCase()} yet`,
                    hint: canCreate ? `Create the first ${spec.label.toLowerCase()} to get started.` : "Nothing has been added yet.",
                    action: canCreate ? (
                      <Button onClick={() => setForm({ record: null })} className="mt-1">
                        <Plus className="h-4 w-4" /> New {spec.label.toLowerCase()}
                      </Button>
                    ) : undefined,
                  }
            }
            rowActions={(r) => (
              <span className="inline-flex gap-1">
                <Button variant="ghost" className="h-7 px-2" aria-label={`View ${spec.label.toLowerCase()}`} title="View" onClick={() => setViewing(r)}>
                  <Eye className="h-4 w-4" />
                </Button>
                {canEdit && (
                  <Button variant="ghost" className="h-7 px-2" aria-label={`Edit ${spec.label.toLowerCase()}`} title="Edit" onClick={() => setForm({ record: r })}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                )}
                {canDelete && (
                  <Button variant="ghost" className="h-7 px-2 text-bad hover:bg-bad-bg" aria-label={`Delete ${spec.label.toLowerCase()}`} title="Delete" onClick={() => setDeleting(r)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </span>
            )}
          />
        </>
      )}

      {form && (
        <RecordForm
          spec={spec}
          record={form.record}
          onClose={() => setForm(null)}
          onSaved={(m) => {
            setForm(null);
            setNotice(m);
            setReload((n) => n + 1);
          }}
        />
      )}

      {viewing && (
        <Modal
          title={`${spec.label} details`}
          onClose={() => setViewing(null)}
          footer={
            <Button variant="secondary" onClick={() => setViewing(null)}>
              Close
            </Button>
          }
        >
          <dl className="grid grid-cols-[9rem_1fr] gap-x-4 gap-y-2 text-[13px]">
            {spec.fields.map((f) => (
              <div key={f.key} className="contents">
                <dt className="text-ink-soft">{f.label}</dt>
                <dd className="whitespace-pre-wrap break-words">{f.key === "status" ? <StatusBadge value={viewing.status} /> : String(viewing[f.key] ?? "—")}</dd>
              </div>
            ))}
          </dl>
        </Modal>
      )}

      {deleting && (
        <Modal
          title={`Delete ${spec.label.toLowerCase()}?`}
          width="sm"
          onClose={() => setDeleting(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setDeleting(null)}>
                Cancel
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void doDelete()}>
                Delete
              </Button>
            </>
          }
        >
          <p className="text-[13px] text-ink-soft">
            This permanently removes <span className="font-medium text-ink">{String(deleting.code ?? "")}</span>. If it is already used elsewhere, deletion is blocked and you can mark it inactive instead.
          </p>
        </Modal>
      )}
    </div>
  );
}
