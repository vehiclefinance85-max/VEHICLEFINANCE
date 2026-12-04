import { useEffect, useState } from "react";
import { Pencil, Plus, Search, Trash2 } from "lucide-react";
import { LEDGER_KINDS, LEDGER_NATURES, type LedgerAccountRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { DataTable, type Column } from "@/components/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { SelectField } from "@/components/ui/FormControls";
import { PAGE_SIZE, useServerList } from "@/hooks/useServerList";
import { ApiError, api } from "@/lib/api";
import { natureLabel } from "./labels";

type Form = { code: string; name: string; nature: string; kind: string; status: string };
const EMPTY: Form = { code: "", name: "", nature: "expense", kind: "general", status: "active" };

export function AccountMasterPage() {
  const { can } = useAuth();
  const [nature, setNature] = useState("");
  const [kind, setKind] = useState("");
  const list = useServerList<LedgerAccountRow>("/accounting/accounts", { key: "code", dir: "asc" }, { nature, kind });
  const [editing, setEditing] = useState<{ id: string | null; form: Form; system: boolean } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<LedgerAccountRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const canCreate = can("accounting:create");
  const canEdit = can("accounting:edit");
  const canDelete = can("accounting:delete");

  useEffect(() => { if (notice) { const t = setTimeout(() => setNotice(null), 4000); return () => clearTimeout(t); } return undefined; }, [notice]);

  const open = (a: LedgerAccountRow | null) => {
    setErrors({}); setFormError(null);
    setEditing(a ? { id: a.id, form: { code: a.code, name: a.name, nature: a.nature, kind: a.kind, status: a.status }, system: a.isSystem } : { id: null, form: EMPTY, system: false });
  };

  const save = async () => {
    if (!editing) return;
    setBusy(true); setErrors({}); setFormError(null);
    try {
      if (editing.id) await api(`/accounting/accounts/${editing.id}`, { method: "PUT", body: editing.form });
      else await api("/accounting/accounts", { body: editing.form });
      setEditing(null); setNotice(editing.id ? "Account updated." : "Account created."); list.reload();
    } catch (e) {
      if (e instanceof ApiError) { if (e.fields) setErrors(e.fields); setFormError(e.fields ? "Please correct the highlighted fields." : e.message); }
      else setFormError("Could not reach the server.");
    } finally { setBusy(false); }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    try { await api(`/accounting/accounts/${removing.id}`, { method: "DELETE" }); setRemoving(null); setNotice("Account deleted."); list.reload(); }
    catch (e) { list.setError(e instanceof ApiError ? e.message : "Could not delete."); setRemoving(null); }
    finally { setBusy(false); }
  };

  const columns: Column<LedgerAccountRow>[] = [
    { key: "code", header: "Code", sortable: true },
    { key: "name", header: "Name", sortable: true, render: (r) => <span>{r.name}{r.isSystem && <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-[11px] text-ink-soft">System</span>}</span> },
    { key: "nature", header: "Nature", sortable: true, render: (r) => natureLabel(r.nature) },
    { key: "kind", header: "Kind", sortable: true, render: (r) => LEDGER_KINDS.find((k) => k.value === r.kind)?.label ?? r.kind },
    { key: "entries", header: "Entries here", sortable: true, align: "right" },
    { key: "status", header: "Status", sortable: true, render: (r) => <span className={r.status === "active" ? "text-ok" : "text-ink-faint"}>{r.status === "active" ? "Active" : "Inactive"}</span> },
  ];
  const input = "h-8 rounded border border-line bg-white px-2 text-xs";
  const f = editing?.form;
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setEditing((s) => (s ? { ...s, form: { ...s.form, [k]: e.target.value } } : s));

  return (
    <div>
      <PageHeader
        title="Account Master"
        description="The chart of accounts that vouchers post to. System accounts are used by the application itself: they can be renamed but not removed. An account with entries can be made inactive but not deleted."
        actions={canCreate ? <Button onClick={() => open(null)}><Plus className="h-4 w-4" /> New account</Button> : undefined}
      />
      {notice && <p role="status" className="mb-3 rounded bg-ok-bg px-3 py-2 text-xs text-ok">{notice}</p>}
      {list.error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{list.error}</p>}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-ink-faint" aria-hidden />
          <input type="search" aria-label="Search accounts" placeholder="Code or name" value={list.search} onChange={(e) => list.setSearch(e.target.value)} className={`${input} w-64 pl-8`} />
        </div>
        <select aria-label="Filter by nature" value={nature} onChange={(e) => setNature(e.target.value)} className={input}><option value="">All natures</option>{LEDGER_NATURES.map((n) => <option key={n.value} value={n.value}>{n.label}</option>)}</select>
        <select aria-label="Filter by kind" value={kind} onChange={(e) => setKind(e.target.value)} className={input}><option value="">All kinds</option>{LEDGER_KINDS.map((n) => <option key={n.value} value={n.value}>{n.label}</option>)}</select>
        <select aria-label="Filter by status" value={list.status} onChange={(e) => list.setStatus(e.target.value)} className={input}><option value="">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option></select>
      </div>
      <DataTable<LedgerAccountRow>
        columns={columns} rows={list.rows} rowKey={(r) => r.id} loading={list.loading} total={list.total} page={list.page} pageSize={PAGE_SIZE}
        onPage={list.setPage} sort={list.sort} onSort={list.onSort}
        empty={{ title: "No accounts match", hint: "Try a different search or clear the filters." }}
        rowActions={(r) => (
          <span className="flex gap-1">
            {canEdit && <Button variant="ghost" className="h-7 px-2" aria-label={`Edit ${r.name}`} onClick={() => open(r)}><Pencil className="h-4 w-4" /></Button>}
            {canDelete && !r.isSystem && <Button variant="ghost" className="h-7 px-2" aria-label={`Delete ${r.name}`} onClick={() => setRemoving(r)}><Trash2 className="h-4 w-4" /></Button>}
          </span>
        )}
      />
      {editing && f && (
        <Modal title={editing.id ? "Edit account" : "New account"} onClose={() => setEditing(null)}
          footer={<><Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button><Button loading={busy} onClick={() => void save()}>Save</Button></>}>
          <div className="space-y-3">
            {formError && <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{formError}</p>}
            <Field label="Code" required value={f.code} onChange={set("code")} error={errors.code} disabled={editing.system} maxLength={20} hint={editing.system ? "Fixed for system accounts" : "Letters, digits and hyphens"} />
            <Field label="Name" required value={f.name} onChange={set("name")} error={errors.name} maxLength={100} />
            <SelectField label="Nature" required options={LEDGER_NATURES.map((n) => ({ value: n.value, label: n.label }))} value={f.nature} onChange={set("nature")} error={errors.nature} disabled={editing.system} />
            <SelectField label="Kind" options={LEDGER_KINDS.map((n) => ({ value: n.value, label: n.label }))} value={f.kind} onChange={set("kind")} error={errors.kind} disabled={editing.system} />
            {editing.id && !editing.system && <SelectField label="Status" options={[{ value: "active", label: "Active" }, { value: "inactive", label: "Inactive" }]} value={f.status} onChange={set("status")} error={errors.status} />}
            <p className="text-xs text-ink-faint">Cash and bank accounts feed the Cash Book and Bank Book and are the only accounts a Contra entry can use. The nature and kind of an account cannot change once it has entries.</p>
          </div>
        </Modal>
      )}
      {removing && (
        <Modal title={`Delete ${removing.name}?`} width="sm" onClose={() => setRemoving(null)}
          footer={<><Button variant="secondary" onClick={() => setRemoving(null)}>Cancel</Button><Button variant="danger" loading={busy} onClick={() => void remove()}>Delete account</Button></>}>
          <p className="text-[13px] text-ink-soft">This removes the account from the chart. It is only possible while the account has no entries in any branch.</p>
        </Modal>
      )}
    </div>
  );
}
