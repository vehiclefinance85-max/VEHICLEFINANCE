import { useCallback, useEffect, useRef, useState } from "react";
import { Download, FilePlus2, FileText, Image as ImageIcon, Ban } from "lucide-react";
import { DOCUMENT_CATEGORIES, DOCUMENT_MAX_BYTES, type DocumentEntity, type DocumentRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/FormControls";
import { Modal } from "@/components/ui/Modal";
import { ApiError, api, download, uploadFile } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";

export const categoryLabel = (v: string): string => DOCUMENT_CATEGORIES.find((c) => c.value === v)?.label ?? v;
export const formatSize = (b: number): string => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);
export const DocIcon = ({ mime }: { mime: string }) => (mime === "application/pdf" ? <FileText className="h-4 w-4 text-ink-soft" aria-hidden /> : <ImageIcon className="h-4 w-4 text-ink-soft" aria-hidden />);
const ACCEPT = "application/pdf,image/png,image/jpeg";

export async function downloadDocument(d: DocumentRow): Promise<void> {
  await download(`/documents/${d.id}/download`, d.originalName);
}

interface Props {
  entityType: DocumentEntity;
  entityId: string;
  /** Permission to attach and void: edit on the record's own module. */
  canEdit: boolean;
  defaultCategory?: string;
}

/** The documents attached to one record, with upload, download and void. Used on every profile page. */
export function DocumentsPanel({ entityType, entityId, canEdit, defaultCategory = "other" }: Props) {
  const { branchId } = useAuth();
  const [rows, setRows] = useState<DocumentRow[] | null>(null);
  const [showVoided, setShowVoided] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [voiding, setVoiding] = useState<DocumentRow | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ rows: DocumentRow[] }>(`/documents?entityType=${entityType}&entityId=${entityId}&pageSize=100${showVoided ? "&includeVoided=true" : ""}`);
      setRows(r.rows);
      setError(null);
    } catch (e) { setError(e instanceof ApiError ? e.message : "Could not load documents."); }
  }, [entityType, entityId, showVoided]);
  useEffect(() => { if (branchId) void load(); }, [load, branchId]);

  const open = async (d: DocumentRow) => {
    try { await downloadDocument(d); setError(null); } catch (e) { setError(e instanceof ApiError ? e.message : "Could not download the file."); }
  };

  return (
    <Section
      title="Documents"
      description="PDF, PNG or JPEG files up to 5 MB. A document cannot be deleted; a wrong one is voided with a reason and stays on record."
      actions={
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-ink-soft"><input type="checkbox" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} /> Show voided</label>
          {canEdit && <Button variant="secondary" className="h-8" onClick={() => setAdding(true)}><FilePlus2 className="h-4 w-4" /> Add document</Button>}
        </div>
      }
    >
      <div data-testid={`documents-${entityType}`}>
        {error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{error}</p>}
        {rows === null ? <p className="text-xs text-ink-soft">Loading…</p> : rows.length === 0 ? (
          <p className="text-[13px] text-ink-soft">No documents attached.</p>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <DocIcon mime={d.mimeType} />
                  <div className="min-w-0">
                    <p className={`truncate text-[13px] font-medium ${d.voidedAt ? "text-ink-faint line-through" : ""}`}>{d.title}</p>
                    <p className="truncate text-xs text-ink-soft">
                      {categoryLabel(d.category)} · {d.originalName} · {formatSize(d.sizeBytes)} · {formatDate(d.uploadedAt.slice(0, 10))}{d.uploadedByName ? ` · ${d.uploadedByName}` : ""}
                    </p>
                    {d.voidedAt && <p className="text-xs text-bad">Voided: {d.voidReason}</p>}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button variant="ghost" className="h-7 px-2" aria-label={`Download ${d.title}`} title="Download" onClick={() => void open(d)}><Download className="h-4 w-4" /></Button>
                  {canEdit && !d.voidedAt && <Button variant="ghost" className="h-7 px-2" aria-label={`Void ${d.title}`} title="Void" onClick={() => setVoiding(d)}><Ban className="h-4 w-4" /></Button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {adding && <AddModal entityType={entityType} entityId={entityId} defaultCategory={defaultCategory} onClose={() => setAdding(false)} onDone={async () => { setAdding(false); await load(); }} />}
      {voiding && <VoidModal doc={voiding} onClose={() => setVoiding(null)} onDone={async () => { setVoiding(null); await load(); }} />}
    </Section>
  );
}

function AddModal({ entityType, entityId, defaultCategory, onClose, onDone }: { entityType: DocumentEntity; entityId: string; defaultCategory: string; onClose: () => void; onDone: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState(defaultCategory);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pick = (f: File | null) => {
    setFile(f);
    if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, "").slice(0, 120));
    setErrors((e) => ({ ...e, file: "" }));
  };
  const save = async () => {
    const e: Record<string, string> = {};
    if (!file) e.file = "Choose a file";
    else if (!ACCEPT.split(",").includes(file.type)) e.file = "Only PDF, PNG and JPEG files are accepted";
    else if (file.size === 0) e.file = "The file is empty";
    else if (file.size > DOCUMENT_MAX_BYTES) e.file = "The file is larger than 5 MB";
    if (!title.trim()) e.title = "Enter a title";
    setErrors(e);
    if (Object.values(e).some(Boolean) || !file) return;
    setBusy(true); setFormError(null);
    try {
      const q = new URLSearchParams({ entityType, entityId, category, title: title.trim(), filename: file.name });
      await uploadFile(`/documents?${q}`, file);
      await onDone();
    } catch (err) {
      if (err instanceof ApiError) { setFormError(err.message); if (err.fields) setErrors(err.fields); } else setFormError("Could not upload the file.");
    } finally { setBusy(false); }
  };
  return (
    <Modal title="Add a document" width="sm" onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={() => void save()}>Upload</Button></>}>
      <div className="space-y-3">
        {formError && <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{formError}</p>}
        <div className="space-y-1">
          <label htmlFor="doc-file" className="block text-xs font-medium text-ink-soft">File<span className="ml-0.5 text-bad">*</span></label>
          <input id="doc-file" ref={input} type="file" accept={ACCEPT} data-testid="doc-file" onChange={(e) => pick(e.target.files?.[0] ?? null)} className="block w-full text-xs file:mr-3 file:rounded file:border file:border-line file:bg-white file:px-3 file:py-1.5 file:text-xs" />
          {errors.file && <p className="text-xs text-bad">{errors.file}</p>}
        </div>
        <Field label="Title" required value={title} onChange={(e) => setTitle(e.target.value)} error={errors.title} maxLength={120} />
        <SelectField label="Category" options={DOCUMENT_CATEGORIES.map((c) => ({ value: c.value, label: c.label }))} value={category} onChange={(e) => setCategory(e.target.value)} error={errors.category} />
      </div>
    </Modal>
  );
}

function VoidModal({ doc, onClose, onDone }: { doc: DocumentRow; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (reason.trim().length < 3) { setError("Give a reason (at least 3 characters)"); return; }
    setBusy(true);
    try { await api(`/documents/${doc.id}/void`, { body: { reason: reason.trim() } }); await onDone(); }
    catch (e) { setError(e instanceof ApiError ? e.message : "Could not void the document."); }
    finally { setBusy(false); }
  };
  return (
    <Modal title="Void document" width="sm" onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={() => void save()}>Void document</Button></>}>
      <div className="space-y-3">
        <p className="text-[13px] text-ink-soft">“{doc.title}” will be hidden from the list but kept on record with your reason. This cannot be undone.</p>
        <Field label="Reason" required value={reason} onChange={(e) => setReason(e.target.value)} error={error ?? undefined} maxLength={300} />
      </div>
    </Modal>
  );
}
