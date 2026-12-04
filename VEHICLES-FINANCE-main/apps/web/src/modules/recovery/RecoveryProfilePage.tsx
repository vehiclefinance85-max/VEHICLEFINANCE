import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { ArrowLeft, Pencil } from "lucide-react";
import { formatPaise, type FinanceOfficer, type RecoveryDetail, type RecoveryStatus } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { PageHeader } from "@/components/PageHeader";
import { Detail, Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SelectField, TextareaField } from "@/components/ui/FormControls";
import { Modal } from "@/components/ui/Modal";
import { ApiError, api } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";
import { FinanceStatusBadge } from "@/modules/finance/labels";
import { RecoveryBadge, recoveryActionLabel, recoveryLabel } from "./labels";
import { DocumentsPanel } from "@/components/DocumentsPanel";
import { LettersPanel } from "@/components/LettersPanel";

const today = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const STEP_HELP: Record<string, string> = {
  recovery_pending: "The notice has gone out and recovery is under way.",
  seized: "Record that the vehicle has been seized. The finance account will be marked Seized.",
  in_yard: "Record the yard where the vehicle is now kept.",
  released: "Return the vehicle to the customer, or withdraw the notice. If the vehicle had been seized, the finance account goes back to Active.",
  auctioned: "Record the auction and the amount it realised.",
  settled: "Record the final settlement and close this case. Record any money received as a receipt on the finance account.",
};

export function RecoveryProfilePage() {
  const { id } = useParams();
  const { can, branchId } = useAuth();
  const location = useLocation();
  const [c, setC] = useState<RecoveryDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>((location.state as { notice?: string } | null)?.notice ?? null);
  const [move, setMove] = useState<RecoveryStatus | null>(null);
  const [edit, setEdit] = useState(false);

  const load = useCallback(async () => {
    if (!id || !branchId) return;
    try {
      const r = await api<{ case: RecoveryDetail }>(`/recovery/cases/${id}`);
      setC(r.case);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load the case.");
    } finally {
      setLoading(false);
    }
  }, [id, branchId]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  if (loading) return <p className="text-ink-faint">Loading…</p>;
  if (error || !c) {
    return (
      <div>
        <PageHeader title="Recovery case" description={error ?? "Case not found."} />
        <Link to="/finance/recovery" className="text-xs text-navy-700 hover:underline">Back to vehicle seizing</Link>
      </div>
    );
  }
  const canEdit = can("finance:edit");
  const open = c.status !== "released" && c.status !== "settled";

  return (
    <div className="max-w-5xl">
      <Link to="/finance/recovery" className="mb-3 inline-flex items-center gap-1 text-xs text-ink-soft hover:text-ink">
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> All recovery cases
      </Link>
      <PageHeader
        title={`Recovery case ${c.caseNo}`}
        description={`${c.customerName} · ${c.vehicleLabel} (${c.registrationNo ?? ""}) · notice issued ${formatDate(c.noticeDate)}`}
        actions={
          <>
            <RecoveryBadge value={c.status} />
            {canEdit && open && (
              <Button variant="secondary" onClick={() => setEdit(true)}>
                <Pencil className="h-4 w-4" /> Edit details
              </Button>
            )}
          </>
        }
      />
      {notice && <p role="status" className="mb-3 rounded bg-ok-bg px-3 py-2 text-xs text-ok">{notice}</p>}

      {canEdit && c.allowedTransitions.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded border border-line bg-white px-4 py-3">
          <span className="mr-2 text-xs text-ink-soft">Next step:</span>
          {c.allowedTransitions.map((t, i) => (
            <Button key={t} variant={i === 0 && t !== "released" ? "primary" : "secondary"} onClick={() => setMove(t)}>
              {recoveryActionLabel(t)}
            </Button>
          ))}
        </div>
      )}

      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        {[
          ["Outstanding now", formatPaise(c.outstanding), ""],
          ["Overdue now", `${formatPaise(c.overdueAmount)} (${c.overdueCount})`, c.overdueAmount > 0 ? "text-bad" : ""],
          ["Outstanding at notice", formatPaise(c.outstandingAtNotice), ""],
        ].map(([l, v, tone]) => (
          <div key={l} className="rounded border border-line bg-white px-4 py-3">
            <p className="text-xs text-ink-faint">{l}</p>
            <p className={`mt-0.5 text-base font-semibold tabular-nums ${tone}`}>{v}</p>
          </div>
        ))}
      </div>

      <div className="space-y-5">
        <Section title="Case details">
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
            <Detail label="Finance account">
              <span className="inline-flex items-center gap-2">
                <Link to={`/finance/accounts/${c.accountId}`} className="text-navy-700 hover:underline">{c.accountNo}</Link>
                <FinanceStatusBadge value={c.accountStatus as never} />
              </span>
            </Detail>
            <Detail label="Customer">
              {can("customers:view") ? <Link to={`/customers/${c.customerId}`} className="text-navy-700 hover:underline">{c.customerName}</Link> : c.customerName}
            </Detail>
            <Detail label="Vehicle">
              {can("vehicles:view") ? <Link to={`/vehicles/${c.vehicleId}`} className="text-navy-700 hover:underline">{c.vehicleLabel} · {c.registrationNo}</Link> : c.vehicleLabel}
            </Detail>
            <Detail label="Reason">{c.reason}</Detail>
            <Detail label="Recovery officer">{c.recoveryOfficerName}</Detail>
            <Detail label="Vehicle location">{c.vehicleLocation}</Detail>
            <Detail label="Seized on">{c.seizedDate ? formatDate(c.seizedDate) : null}</Detail>
            <Detail label="Yard">{c.yardName ? `${c.yardName} (from ${formatDate(c.yardInDate ?? "")})` : null}</Detail>
            <Detail label="Released on">{c.releasedDate ? formatDate(c.releasedDate) : null}</Detail>
            <Detail label="Auction">{c.auctionDate ? `${formatDate(c.auctionDate)} · ${formatPaise(c.auctionAmount ?? 0)}` : null}</Detail>
            <Detail label="Settlement">{c.settledDate ? `${formatDate(c.settledDate)} · ${formatPaise(c.settlementAmount ?? 0)}` : null}</Detail>
            <Detail label="Remarks">{c.remarks}</Detail>
          </dl>
        </Section>

        <Section title="History" description="Every step of this case, oldest first. History cannot be edited.">
          <ol className="space-y-3">
            {c.events.map((e) => (
              <li key={e.id} className="text-[13px]">
                <span className="font-medium">{e.fromStatus ? `${recoveryLabel(e.fromStatus)} → ` : ""}{recoveryLabel(e.toStatus)}</span>
                <span className="text-ink-faint"> · {formatDate(e.eventDate)}{e.byName ? ` · ${e.byName}` : ""}</span>
                {(e.location || e.amount !== null) && (
                  <p className="text-xs text-ink-soft">{[e.location, e.amount !== null ? formatPaise(e.amount) : null].filter(Boolean).join(" · ")}</p>
                )}
                {e.note && <p className="text-xs text-ink-soft">{e.note}</p>}
              </li>
            ))}
          </ol>
        </Section>
        <DocumentsPanel entityType="recovery_case" entityId={c.id} canEdit={can("finance:edit")} defaultCategory="notice" />

        <LettersPanel accountId={c.accountId} canIssue={can("finance:create")} />
      </div>

      {move && (
        <StepModal
          caseId={c.id}
          to={move}
          onClose={() => setMove(null)}
          onDone={async (msg) => { setMove(null); setNotice(msg); await load(); }}
        />
      )}
      {edit && (
        <EditModal
          c={c}
          onClose={() => setEdit(false)}
          onDone={async () => { setEdit(false); setNotice("Case details updated."); await load(); }}
        />
      )}
    </div>
  );
}

function StepModal({ caseId, to, onClose, onDone }: { caseId: string; to: RecoveryStatus; onClose: () => void; onDone: (msg: string) => Promise<void> }) {
  const [v, setV] = useState({ date: today(), note: "", location: "", yardName: "", amount: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((s) => ({ ...s, [k]: e.target.value }));

  const save = async () => {
    setBusy(true);
    setErrors({});
    setFormError(null);
    try {
      await api(`/recovery/cases/${caseId}/status`, { body: { to, ...v } });
      await onDone(`Case is now ${recoveryLabel(to).toLowerCase()}.`);
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.fields) setErrors(e.fields);
        setFormError(e.fields ? "Please correct the highlighted fields." : e.message);
      } else setFormError("Could not reach the server.");
      setBusy(false);
    }
  };

  return (
    <Modal
      title={recoveryActionLabel(to)}
      width="sm"
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={() => void save()}>Confirm</Button></>}
    >
      <div className="space-y-3">
        <p className="text-[13px] text-ink-soft">{STEP_HELP[to]}</p>
        {formError && <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{formError}</p>}
        <Field label="Date" type="date" value={v.date} onChange={set("date")} error={errors.date} />
        {to === "seized" && <Field label="Vehicle location" required value={v.location} onChange={set("location")} error={errors.location} />}
        {to === "in_yard" && <Field label="Yard name" required value={v.yardName} onChange={set("yardName")} error={errors.yardName} />}
        {(to === "auctioned" || to === "settled") && (
          <Field label={to === "auctioned" ? "Auction amount" : "Settlement amount"} required inputMode="decimal" value={v.amount} onChange={set("amount")} error={errors.amount} />
        )}
        <TextareaField label={to === "released" ? "Reason" : "Note (optional)"} required={to === "released"} value={v.note} onChange={set("note")} error={errors.note} maxLength={300} />
      </div>
    </Modal>
  );
}

function EditModal({ c, onClose, onDone }: { c: RecoveryDetail; onClose: () => void; onDone: () => Promise<void> }) {
  const [v, setV] = useState({ reason: c.reason, recoveryOfficerId: c.recoveryOfficerId ?? "", vehicleLocation: c.vehicleLocation ?? "", remarks: c.remarks ?? "" });
  const [officers, setOfficers] = useState<FinanceOfficer[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ officers: FinanceOfficer[] }>("/recovery/officers").then((r) => setOfficers(r.officers)).catch(() => setOfficers([]));
  }, []);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((s) => ({ ...s, [k]: e.target.value }));
  const options = [{ value: "", label: "Not assigned" }, ...officers.map((o) => ({ value: o.id, label: o.fullName }))];
  const save = async () => {
    setBusy(true);
    setErrors({});
    setFormError(null);
    try {
      await api(`/recovery/cases/${c.id}`, { method: "PUT", body: v });
      await onDone();
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.fields) setErrors(e.fields);
        setFormError(e.fields ? "Please correct the highlighted fields." : e.message);
      } else setFormError("Could not reach the server.");
      setBusy(false);
    }
  };
  return (
    <Modal title="Edit case details" onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={() => void save()}>Save changes</Button></>}>
      <div className="space-y-3">
        {formError && <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{formError}</p>}
        <Field label="Reason for recovery" required value={v.reason} onChange={set("reason")} error={errors.reason} maxLength={300} />
        <SelectField label="Recovery officer" options={options} value={v.recoveryOfficerId} onChange={set("recoveryOfficerId")} error={errors.recoveryOfficerId} />
        <Field label="Vehicle location" value={v.vehicleLocation} onChange={set("vehicleLocation")} error={errors.vehicleLocation} />
        <TextareaField label="Remarks" value={v.remarks} onChange={set("remarks")} error={errors.remarks} />
      </div>
    </Modal>
  );
}
