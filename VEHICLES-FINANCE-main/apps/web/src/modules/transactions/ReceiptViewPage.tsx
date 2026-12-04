import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Printer, Undo2 } from "lucide-react";
import { formatPaise, type ReceiptDetail } from "@vfe/shared";
import { useCompany } from "@/modules/settings/CompanyContext";
import { useAuth } from "@/auth/AuthContext";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { TextareaField } from "@/components/ui/FormControls";
import { ApiError, api } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";
import { ReceiptBadge, modeLabel } from "./labels";

export function ReceiptViewPage() {
  const { id } = useParams();
  const { can, branchId } = useAuth();
  const { company } = useCompany();
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as { notice?: string; fullyPaid?: boolean } | null;
  const [r, setR] = useState<ReceiptDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(state?.notice ?? null);
  const [reversing, setReversing] = useState(false);

  const load = useCallback(async () => {
    if (!id || !branchId) return;
    try { setR((await api<{ receipt: ReceiptDetail }>(`/transactions/receipts/${id}`)).receipt); setError(null); }
    catch (e) { setError(e instanceof ApiError ? e.message : "Could not load the receipt."); }
  }, [id, branchId]);
  useEffect(() => { void load(); }, [load]);

  if (!branchId) return <PageHeader title="Receipt" description="Select a branch in the top bar first." />;
  if (error) return <div><PageHeader title="Receipt" /><p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{error}</p><Link to="/transactions/receipts" className="mt-3 inline-block text-xs text-navy-700 hover:underline">Back to receipts</Link></div>;
  if (!r) return <p className="text-ink-faint">Loading…</p>;

  const reversed = r.status === "reversed";
  return (
    <div>
      <div className="no-print">
        <PageHeader
          title={`Receipt ${r.receiptNo}`}
          description="Check the details, then print a copy for the customer."
          actions={
            <>
              <Button variant="secondary" onClick={() => navigate("/transactions/receipts")}><ArrowLeft className="h-4 w-4" /> All receipts</Button>
              {!reversed && can("transactions:edit") && <Button variant="secondary" onClick={() => setReversing(true)}><Undo2 className="h-4 w-4" /> Reverse</Button>}
              <Button onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button>
            </>
          }
        />
        {notice && <p role="status" className="mb-3 rounded bg-ok-bg px-3 py-2 text-xs text-ok">{notice}</p>}
        {state?.fullyPaid && can("finance:edit") && (
          <p role="status" className="mb-3 rounded bg-ok-bg px-3 py-2 text-xs text-ok">
            This account is now fully paid. <Link className="font-medium underline" to={`/finance/accounts/${r.accountId}`}>Open the account</Link> to close it.
          </p>
        )}
        {reversed && (
          <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">
            Reversed on {formatDate(r.reversedAt?.slice(0, 10) ?? "")} by {r.reversedByName ?? "—"}: {r.reversalReason}. The amount no longer counts towards the account.
          </p>
        )}
      </div>

      {/* The receipt itself: plain black on white in a serif face, so a printed copy looks like an ordinary office receipt. */}
      <article className="print-area mx-auto max-w-[720px] border border-gray-400 bg-white p-8 text-black" style={{ fontFamily: '"Times New Roman", Times, serif' }} aria-label="Receipt">
        <header className="border-b border-black pb-3 text-center">
          {company.companyName && <p className="text-xs font-bold uppercase tracking-widest">{company.companyName}</p>}
          <h2 className="text-xl font-bold uppercase tracking-wide">{r.branchName}</h2>
          {r.branchAddress && <p className="text-sm">{r.branchAddress}</p>}
          {r.branchPhone && <p className="text-sm">Phone: {r.branchPhone}</p>}
          <p className="mt-2 text-base font-bold uppercase underline">Receipt{reversed ? " (Reversed)" : ""}</p>
        </header>
        <div className="mt-3 flex justify-between text-sm">
          <p>Receipt No: <b>{r.receiptNo}</b>{r.bookLabel && <> &nbsp;·&nbsp; Book No: <b>{r.bookLabel}</b></>}</p>
          <p>Date: <b>{formatDate(r.receiptDate)}</b></p>
        </div>
        <table className="mt-3 w-full text-sm">
          <tbody>
            <Row k="Received with thanks from" v={`${r.customerName} (${r.customerNo})`} />
            <Row k="Address" v={r.customerAddress} />
            <Row k="Finance account" v={r.accountNo} />
            <Row k="Vehicle" v={`${r.vehicleLabel}${r.registrationNo ? ` · ${r.registrationNo}` : ""}`} />
            <Row k="Amount" v={<b className="text-base">{formatPaise(r.amount)}</b>} />
            <Row k="In words" v={r.inWords} />
            <Row k="Payment mode" v={`${modeLabel(r.paymentMode)}${r.instrumentNo ? ` — No. ${r.instrumentNo}` : ""}${r.bankName ? `, ${r.bankName}` : ""}`} />
            {r.narration && <Row k="Narration" v={r.narration} />}
          </tbody>
        </table>
        <table className="mt-4 w-full border border-black text-sm">
          <caption className="border border-b-0 border-black bg-gray-100 px-2 py-1 text-left font-bold">Applied to</caption>
          <thead><tr className="border-b border-black"><th className="px-2 py-1 text-left font-bold">Installment</th><th className="px-2 py-1 text-left font-bold">Due date</th><th className="px-2 py-1 text-right font-bold">Amount</th></tr></thead>
          <tbody>
            {r.allocations.map((a) => (
              <tr key={a.seq}><td className="px-2 py-0.5">No. {a.seq}</td><td className="px-2 py-0.5">{formatDate(a.dueDate)}</td><td className="px-2 py-0.5 text-right tabular-nums">{formatPaise(a.amount)}</td></tr>
            ))}
          </tbody>
        </table>
        {r.advance > 0 && <p className="mt-1 text-xs">Of this, {formatPaise(r.advance)} is paid in advance (installments not yet due).</p>}
        <p className="mt-3 text-sm">Balance outstanding after this receipt: <b>{formatPaise(r.balanceAfter)}</b></p>
        <footer className="mt-10 flex items-end justify-between text-sm">
          <p className="text-xs">Collected by: {r.collectedByName ?? "—"}<br />Entered by: {r.createdByName ?? "—"}</p>
          <p className="border-t border-black px-6 pt-1">Authorised signatory</p>
        </footer>
        <p className="mt-4 text-center text-[11px]">Subject to realisation of cheque. This is a computer-generated receipt.</p>
        {company.receiptFooter && <p className="mt-1 text-center text-[11px]">{company.receiptFooter}</p>}
      </article>

      {reversing && <ReverseModal r={r} onClose={() => setReversing(false)} onDone={async () => { setReversing(false); setNotice("Receipt reversed."); await load(); }} />}
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <tr className="align-top"><td className="w-44 py-0.5 pr-2 font-bold">{k}</td><td className="py-0.5">{v}</td></tr>;
}

function ReverseModal({ r, onClose, onDone }: { r: ReceiptDetail; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr(null);
    try { await api(`/transactions/receipts/${r.id}/reverse`, { body: { reason } }); await onDone(); }
    catch (e) { setErr(e instanceof ApiError ? (e.fields?.reason ?? e.message) : "Could not reach the server."); setBusy(false); }
  };
  return (
    <Modal title={`Reverse ${r.receiptNo}`} width="sm" onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="danger" loading={busy} onClick={() => void save()}>Reverse receipt</Button></>}>
      <div className="space-y-3">
        <p className="text-[13px] text-ink-soft">The {formatPaise(r.amount)} will be taken off the installments it was applied to. The receipt stays on record, marked as reversed. This cannot be undone; if the payment is good after all, record a new receipt.</p>
        {err && <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{err}</p>}
        <TextareaField label="Reason" required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Cheque bounced" maxLength={300} />
      </div>
    </Modal>
  );
}
