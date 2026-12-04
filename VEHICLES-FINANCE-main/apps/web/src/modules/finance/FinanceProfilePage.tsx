import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Eye, EyeOff, Pencil, Trash2 } from "lucide-react";
import {
  BANK_MODES,
  KYC_REVEAL_ROLES,
  PAYMENT_MODES,
  TRANSITION_NEEDS_REASON,
  formatPaise,
  rateMilliToDecimal,
  type FinanceDetail,
  type FinanceOfficer,
  type StoredFinanceStatus,
} from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { PageHeader } from "@/components/PageHeader";
import { Detail, Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SelectField, TextareaField } from "@/components/ui/FormControls";
import { Modal } from "@/components/ui/Modal";
import { ApiError, api } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";
import { ReceiptHistory } from "@/modules/transactions/ReceiptHistory";
import { RecoveryHistory } from "@/modules/recovery/RecoveryHistory";
import { FinanceStatusBadge, InstallmentBadge, frequencyLabel, methodLabel, paymentModeLabel, statusLabel, transitionLabel } from "./labels";
import { DocumentsPanel } from "@/components/DocumentsPanel";
import { LettersPanel } from "@/components/LettersPanel";

function Figure({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded border border-line bg-white px-4 py-3">
      <p className="text-xs text-ink-faint">{label}</p>
      <p className={`mt-0.5 text-base font-semibold tabular-nums ${tone ?? ""}`}>{value}</p>
    </div>
  );
}

export function FinanceProfilePage() {
  const { id } = useParams();
  const { can, branchId, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [a, setA] = useState<FinanceDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>((location.state as { notice?: string } | null)?.notice ?? null);
  const [move, setMove] = useState<StoredFinanceStatus | null>(null);
  const [reason, setReason] = useState("");
  const [moveError, setMoveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editMeta, setEditMeta] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id || !branchId) return;
    try {
      const r = await api<{ account: FinanceDetail }>(`/finance/accounts/${id}`);
      setA(r.account);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load the account.");
    } finally {
      setLoading(false);
    }
  }, [id, branchId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  // A revealed account number hides itself again after 30 seconds.
  useEffect(() => {
    if (!revealed) return;
    const t = setTimeout(() => setRevealed(null), 30_000);
    return () => clearTimeout(t);
  }, [revealed]);

  if (loading) return <p className="text-ink-faint">Loading…</p>;
  if (error || !a) {
    return (
      <div>
        <PageHeader title="Finance account" description={error ?? "Account not found."} />
        <Link to="/finance/accounts" className="text-xs text-navy-700 hover:underline">
          Back to finance accounts
        </Link>
      </div>
    );
  }

  const canEdit = can("finance:edit");
  const canReveal = user ? KYC_REVEAL_ROLES.has(user.role) : false;
  const pending = a.storedStatus === "pending";
  const needsReason = move ? TRANSITION_NEEDS_REASON(a.storedStatus, move) : false;

  const reveal = async () => {
    try {
      const r = await api<{ value: string }>(`/finance/accounts/${a.id}/reveal-bank`, { method: "POST", body: {} });
      setRevealed(r.value);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not reveal the account number.");
    }
  };

  const submitMove = async () => {
    if (!move) return;
    setBusy(true);
    setMoveError(null);
    try {
      await api(`/finance/accounts/${a.id}/status`, { body: { to: move, ...(reason.trim() ? { reason: reason.trim() } : {}) } });
      setMove(null);
      setReason("");
      setNotice(`Account is now ${statusLabel(move).toLowerCase()}.`);
      await load();
    } catch (e) {
      setMoveError(e instanceof ApiError ? e.message : "Could not change the status.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api(`/finance/accounts/${a.id}`, { method: "DELETE" });
      navigate("/finance/accounts", { replace: true });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not delete the account.");
      setConfirmDelete(false);
      setBusy(false);
    }
  };

  return (
    <div className="max-w-5xl">
      <Link to="/finance/accounts" className="mb-3 inline-flex items-center gap-1 text-xs text-ink-soft hover:text-ink">
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> All finance accounts
      </Link>
      <PageHeader
        title={`Account ${a.accountNo}`}
        description={`${a.customerName} · ${a.vehicleLabel} (${a.registrationNo ?? a.vehicleNo}) · financed on ${formatDate(a.financeDate)}`}
        actions={
          <>
            <FinanceStatusBadge value={a.status} />
            {canEdit && pending && (
              <Button variant="secondary" onClick={() => navigate(`/finance/accounts/${a.id}/edit`)}>
                <Pencil className="h-4 w-4" /> Edit terms
              </Button>
            )}
            {canEdit && !pending && (
              <Button variant="secondary" onClick={() => setEditMeta(true)}>
                <Pencil className="h-4 w-4" /> Edit payment details
              </Button>
            )}
            {can("finance:delete") && pending && (
              <Button variant="secondary" className="text-bad" onClick={() => setConfirmDelete(true)}>
                <Trash2 className="h-4 w-4" /> Delete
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

      {canEdit && a.allowedTransitions.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded border border-line bg-white px-4 py-3">
          <span className="mr-2 text-xs text-ink-soft">{pending ? "This account is Pending. Review the schedule, then activate it to lock the terms." : "Change status:"}</span>
          {a.allowedTransitions.map((t) => (
            <Button key={t} variant={t === "active" && pending ? "primary" : "secondary"} onClick={() => { setMove(t); setReason(""); setMoveError(null); }}>
              {transitionLabel(a.storedStatus, t)}
            </Button>
          ))}
        </div>
      )}

      <div className="mb-5 grid gap-3 sm:grid-cols-4">
        <Figure label="Total payable" value={formatPaise(a.totalPayable)} />
        <Figure label="Received" value={formatPaise(a.paidAmount)} />
        <Figure label="Outstanding" value={formatPaise(a.outstanding)} />
        <Figure label="Overdue" value={formatPaise(a.overdueAmount)} tone={a.overdueAmount > 0 ? "text-bad" : ""} />
      </div>

      <div className="space-y-5">
        <Section title="Parties">
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
            <Detail label="Customer">
              {can("customers:view") ? (
                <Link to={`/customers/${a.customerId}`} className="text-navy-700 hover:underline">
                  {a.customerName} <span className="text-ink-faint">· {a.customerNo}</span>
                </Link>
              ) : (
                a.customerName
              )}
            </Detail>
            <Detail label="Vehicle">
              {can("vehicles:view") ? (
                <Link to={`/vehicles/${a.vehicleId}`} className="text-navy-700 hover:underline">
                  {a.vehicleLabel} <span className="text-ink-faint">· {a.registrationNo ?? a.vehicleNo}</span>
                </Link>
              ) : (
                a.vehicleLabel
              )}
            </Detail>
            <Detail label="Finance officer">{a.financeOfficerName}</Detail>
          </dl>
        </Section>

        <Section title="Terms" description={pending ? "Editable until the account is activated." : "Locked. These cannot be changed after activation."}>
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-4">
            <Detail label="Finance amount">{formatPaise(a.financeAmount)}</Detail>
            <Detail label="Down payment">{formatPaise(a.downPayment)}</Detail>
            <Detail label="Initial payment">{formatPaise(a.initialPayment)}</Detail>
            <Detail label="Documentation charges">{formatPaise(a.docCharges)}</Detail>
            <Detail label="RTO charges">{formatPaise(a.rtoCharges)}</Detail>
            <Detail label="HP charges">{formatPaise(a.hpCharges)}</Detail>
            <Detail label="Charges">{a.chargesFinanced ? "Added to financed amount" : "Collected upfront"}</Detail>
            <Detail label="Interest charged on">{formatPaise(a.principal)}</Detail>
            <Detail label="Interest method">{methodLabel(a.interestMethod)}</Detail>
            <Detail label="Interest rate">{rateMilliToDecimal(a.interestRateMilli)}% per year</Detail>
            <Detail label="Total interest">{formatPaise(a.totalInterest)}</Detail>
            <Detail label="Frequency">{frequencyLabel(a.frequency)}</Detail>
            <Detail label="Installments">{a.installmentCount}</Detail>
            <Detail label="Installment amount">{formatPaise(a.emi)}</Detail>
            <Detail label="First installment">{formatDate(a.firstInstallmentDate)}</Detail>
            <Detail label="Last installment">{formatDate(a.lastInstallmentDate)}</Detail>
          </dl>
        </Section>

        <Section title="Payment details">
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-4">
            <Detail label="Payment mode">{paymentModeLabel(a.paymentMode)}</Detail>
            <Detail label="Bank">{a.bankName}</Detail>
            <Detail label="IFSC">{a.bankIfsc}</Detail>
            <Detail label="Account number">
              {a.bankAccountMasked && (
                <span className="inline-flex items-center gap-2">
                  <span className="font-mono">{revealed ?? a.bankAccountMasked}</span>
                  {canReveal &&
                    (revealed ? (
                      <button type="button" onClick={() => setRevealed(null)} className="inline-flex items-center gap-1 text-xs text-navy-700 hover:underline">
                        <EyeOff className="h-3.5 w-3.5" aria-hidden /> Hide
                      </button>
                    ) : (
                      <button type="button" onClick={() => void reveal()} className="inline-flex items-center gap-1 text-xs text-navy-700 hover:underline">
                        <Eye className="h-3.5 w-3.5" aria-hidden /> Show
                      </button>
                    ))}
                </span>
              )}
            </Detail>
            <Detail label="Remarks">{a.remarks}</Detail>
          </dl>
          {a.bankAccountMasked && <p className="mt-3 text-xs text-ink-faint">{canReveal ? "Showing the full number is recorded in the audit log." : "Your role cannot view full account numbers."}</p>}
        </Section>

        <Section title="Installment schedule" description="Received amounts are recorded against installments when receipts are entered (Transactions, Phase 8).">
          <div className="-m-5 overflow-auto">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead className="bg-gray-50">
                <tr>
                  {["No", "Due date", "Principal", "Interest", "Installment", "Received", "Status"].map((h, i) => (
                    <th key={h} scope="col" className={`border-b border-line px-4 py-2 text-xs font-medium text-ink-soft ${i > 1 && i < 6 ? "text-right" : ""}`}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {a.installments.map((r) => (
                  <tr key={r.id}>
                    <td className="border-b border-line px-4 py-2">{r.seq}</td>
                    <td className="border-b border-line px-4 py-2">{formatDate(r.dueDate)}</td>
                    <td className="border-b border-line px-4 py-2 text-right tabular-nums">{formatPaise(r.principal)}</td>
                    <td className="border-b border-line px-4 py-2 text-right tabular-nums">{formatPaise(r.interest)}</td>
                    <td className="border-b border-line px-4 py-2 text-right tabular-nums">{formatPaise(r.amount)}</td>
                    <td className="border-b border-line px-4 py-2 text-right tabular-nums">{formatPaise(r.paidAmount)}</td>
                    <td className="border-b border-line px-4 py-2">{pending ? <span className="text-ink-faint">—</span> : <InstallmentBadge state={r.state} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        <ReceiptHistory accountId={a.id} canReceive={a.storedStatus === "active" || a.storedStatus === "defaulted" || a.storedStatus === "seized"} refreshKey={String(a.paidAmount)} />

        <RecoveryHistory accountId={a.id} canStart={a.storedStatus === "active" || a.storedStatus === "defaulted" || a.storedStatus === "seized"} />

        <Section title="Status history">
          {a.history.length === 0 ? (
            <p className="text-[13px] text-ink-soft">No status changes yet. The account was created on {formatDate(a.createdAt)} and is Pending.</p>
          ) : (
            <ol className="space-y-3">
              {a.history.map((h) => (
                <li key={h.id} className="text-[13px]">
                  <span className="font-medium">
                    {h.fromStatus ? `${statusLabel(h.fromStatus)} → ` : ""}
                    {statusLabel(h.toStatus)}
                  </span>
                  <span className="text-ink-faint">
                    {" "}· {formatDate(h.changedAt)}
                    {h.changedByName ? ` · ${h.changedByName}` : ""}
                  </span>
                  {h.reason && <p className="text-xs text-ink-soft">{h.reason}</p>}
                </li>
              ))}
            </ol>
          )}
        </Section>
        <DocumentsPanel entityType="finance_account" entityId={a.id} canEdit={can("finance:edit")} defaultCategory="agreement" />

        <LettersPanel accountId={a.id} canIssue={can("finance:create") && a.storedStatus !== "pending"} />
      </div>

      {move && (
        <Modal
          title={transitionLabel(a.storedStatus, move)}
          width="sm"
          onClose={() => setMove(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setMove(null)}>
                Cancel
              </Button>
              <Button loading={busy} onClick={() => void submitMove()}>
                Confirm
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <p className="text-[13px] text-ink-soft">
              {move === "active" && pending && "Activating locks the amounts and schedule. They can no longer be edited."}
              {move === "active" && !pending && "The account returns to Active."}
              {move === "defaulted" && "Record that the customer has defaulted on this account."}
              {move === "seized" && "Record that the vehicle has been seized for this account."}
              {move === "closed" && "Closing is final. It is allowed only when every installment has been paid."}
            </p>
            {(needsReason || move === "closed") && (
              <TextareaField label={needsReason ? "Reason" : "Note (optional)"} required={needsReason} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
            )}
            {moveError && (
              <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">
                {moveError}
              </p>
            )}
          </div>
        </Modal>
      )}

      {confirmDelete && (
        <Modal
          title="Delete pending account?"
          width="sm"
          onClose={() => setConfirmDelete(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
                Cancel
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void remove()}>
                Delete
              </Button>
            </>
          }
        >
          <p className="text-[13px] text-ink-soft">
            This removes <span className="font-medium text-ink">{a.accountNo}</span> and its draft schedule. Only a pending account can be deleted; the deletion is recorded in the audit log.
          </p>
        </Modal>
      )}

      {editMeta && (
        <MetaModal
          account={a}
          onClose={() => setEditMeta(false)}
          onSaved={async () => {
            setEditMeta(false);
            setNotice("Payment details updated.");
            await load();
          }}
        />
      )}
    </div>
  );
}

/** After activation only payment and contact details can change; amounts and the schedule are locked. */
function MetaModal({ account, onClose, onSaved }: { account: FinanceDetail; onClose: () => void; onSaved: () => Promise<void> }) {
  const [v, setV] = useState({
    paymentMode: account.paymentMode as string, bankName: account.bankName ?? "", ifsc: account.bankIfsc ?? "", bankAccountNo: "", remarks: account.remarks ?? "", financeOfficerId: account.financeOfficerId ?? "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [officers, setOfficers] = useState<FinanceOfficer[]>([]);
  useEffect(() => {
    api<{ officers: FinanceOfficer[] }>("/finance/officers").then((r) => setOfficers(r.officers)).catch(() => setOfficers([]));
  }, []);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((s) => ({ ...s, [k]: e.target.value }));
  const officerOptions = [{ value: "", label: "Not assigned" }, ...officers.map((o) => ({ value: o.id, label: o.fullName }))];
  if (account.financeOfficerId && !officers.some((o) => o.id === account.financeOfficerId)) officerOptions.push({ value: account.financeOfficerId, label: account.financeOfficerName ?? "Current officer" });

  const save = async () => {
    setBusy(true);
    setErrors({});
    setFormError(null);
    try {
      await api(`/finance/accounts/${account.id}`, { method: "PUT", body: v });
      await onSaved();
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
      title="Edit payment details"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} onClick={() => void save()}>
            Save changes
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-xs text-ink-faint">Amounts, rate and the schedule are locked and cannot be edited here.</p>
        {formError && (
          <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">
            {formError}
          </p>
        )}
        <SelectField label="Payment mode" required options={[...PAYMENT_MODES]} value={v.paymentMode} onChange={set("paymentMode")} error={errors.paymentMode} />
        <Field label="Bank name" required={BANK_MODES.includes(v.paymentMode)} value={v.bankName} onChange={set("bankName")} error={errors.bankName} />
        <Field label="IFSC" value={v.ifsc} onChange={set("ifsc")} error={errors.ifsc} />
        <Field label="Bank account number" autoComplete="off" value={v.bankAccountNo} onChange={set("bankAccountNo")} error={errors.bankAccountNo} hint={account.bankAccountMasked ? `On file: ${account.bankAccountMasked}. Leave blank to keep it.` : undefined} />
        <SelectField label="Finance officer" options={officerOptions} value={v.financeOfficerId} onChange={set("financeOfficerId")} error={errors.financeOfficerId} />
        <TextareaField label="Remarks" value={v.remarks} onChange={set("remarks")} error={errors.remarks} />
      </div>
    </Modal>
  );
}
