import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Printer, Undo2 } from "lucide-react";
import { amountInWords, formatPaise, voucherTypeLabel, type VoucherDetail } from "@vfe/shared";
import { useCompany } from "@/modules/settings/CompanyContext";
import { useAuth } from "@/auth/AuthContext";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { TextareaField } from "@/components/ui/FormControls";
import { ApiError, api } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";

export function VoucherViewPage() {
  const { id } = useParams();
  const { can, branchId } = useAuth();
  const { company } = useCompany();
  const navigate = useNavigate();
  const state = useLocation().state as { notice?: string } | null;
  const [v, setV] = useState<VoucherDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(state?.notice ?? null);
  const [reversing, setReversing] = useState(false);

  const load = useCallback(async () => {
    if (!id || !branchId) return;
    try { setV((await api<{ voucher: VoucherDetail }>(`/accounting/vouchers/${id}`)).voucher); setError(null); }
    catch (e) { setError(e instanceof ApiError ? e.message : "Could not load the voucher."); }
  }, [id, branchId]);
  useEffect(() => { void load(); }, [load]);

  if (!branchId) return <PageHeader title="Voucher" description="Select a branch in the top bar first." />;
  if (error) return <div><PageHeader title="Voucher" /><p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{error}</p><Link to="/transactions/vouchers" className="mt-3 inline-block text-xs text-navy-700 hover:underline">Back to vouchers</Link></div>;
  if (!v) return <p className="text-ink-faint">Loading…</p>;

  const reversed = v.status === "reversed";
  const fromReceipt = v.voucherType === "collection";
  return (
    <div>
      <div className="no-print">
        <PageHeader
          title={v.voucherNo}
          description={`${voucherTypeLabel(v.voucherType)} · check the entries, then print a copy for the file.`}
          actions={
            <>
              <Button variant="secondary" onClick={() => navigate("/transactions/vouchers")}><ArrowLeft className="h-4 w-4" /> All vouchers</Button>
              {!reversed && !fromReceipt && can("accounting:edit") && <Button variant="secondary" onClick={() => setReversing(true)}><Undo2 className="h-4 w-4" /> Reverse</Button>}
              <Button onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button>
            </>
          }
        />
        {notice && <p role="status" className="mb-3 rounded bg-ok-bg px-3 py-2 text-xs text-ok">{notice}</p>}
        {fromReceipt && v.receiptId && <p className="mb-3 rounded bg-gray-100 px-3 py-2 text-xs text-ink-soft">This entry was posted automatically for a customer receipt. <Link className="font-medium text-navy-700 underline" to={`/transactions/receipts/${v.receiptId}`}>Open the receipt</Link>; reversing the receipt reverses this entry.</p>}
        {reversed && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">Reversed on {formatDate(v.reversedAt?.slice(0, 10) ?? "")} by {v.reversedByName ?? "—"}: {v.reversalReason}. These entries no longer count in any balance.</p>}
      </div>

      <article className="print-area mx-auto max-w-[720px] border border-gray-400 bg-white p-8 text-black" style={{ fontFamily: '"Times New Roman", Times, serif' }} aria-label="Voucher">
        <header className="border-b border-black pb-3 text-center">
          {company.companyName && <p className="text-xs font-bold uppercase tracking-widest">{company.companyName}</p>}
          <h2 className="text-xl font-bold uppercase tracking-wide">{v.branchName}</h2>
          <p className="mt-2 text-base font-bold uppercase underline">{voucherTypeLabel(v.voucherType)}{reversed ? " (Reversed)" : ""}</p>
        </header>
        <div className="mt-3 flex justify-between text-sm"><p>Voucher No: <b>{v.voucherNo}</b></p><p>Date: <b>{formatDate(v.voucherDate)}</b></p></div>
        <table className="mt-3 w-full border border-black text-sm">
          <thead><tr className="border-b border-black bg-gray-100"><th className="px-2 py-1 text-left font-bold">Account</th><th className="px-2 py-1 text-right font-bold">Debit</th><th className="px-2 py-1 text-right font-bold">Credit</th></tr></thead>
          <tbody>
            {v.lines.map((l) => (
              <tr key={l.seq} className="border-b border-gray-300">
                <td className="px-2 py-1">{l.accountName} <span className="text-xs">({l.accountCode}){l.financeAccountNo ? ` · A/c ${l.financeAccountNo}` : ""}</span></td>
                <td className="px-2 py-1 text-right tabular-nums">{l.debit ? formatPaise(l.debit) : ""}</td>
                <td className="px-2 py-1 text-right tabular-nums">{l.credit ? formatPaise(l.credit) : ""}</td>
              </tr>
            ))}
            <tr className="font-bold"><td className="px-2 py-1">Total</td><td className="px-2 py-1 text-right tabular-nums">{formatPaise(v.total)}</td><td className="px-2 py-1 text-right tabular-nums">{formatPaise(v.total)}</td></tr>
          </tbody>
        </table>
        <p className="mt-3 text-sm">Amount in words: <b>{amountInWords(v.total)}</b></p>
        {v.narration && <p className="mt-1 text-sm">Narration: {v.narration}</p>}
        <footer className="mt-12 grid grid-cols-3 gap-4 text-center text-sm">
          <p className="border-t border-black pt-1">Prepared by<br /><span className="text-xs">{v.createdByName ?? "—"}</span></p>
          <p className="border-t border-black pt-1">Checked by</p>
          <p className="border-t border-black pt-1">Authorised signatory</p>
        </footer>
      </article>

      {reversing && <ReverseModal v={v} onClose={() => setReversing(false)} onDone={async () => { setReversing(false); setNotice("Voucher reversed."); await load(); }} />}
    </div>
  );
}

function ReverseModal({ v, onClose, onDone }: { v: VoucherDetail; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr(null);
    try { await api(`/accounting/vouchers/${v.id}/reverse`, { body: { reason } }); await onDone(); }
    catch (e) { setErr(e instanceof ApiError ? (e.fields?.reason ?? e.message) : "Could not reach the server."); setBusy(false); }
  };
  return (
    <Modal title={`Reverse ${v.voucherNo}`} width="sm" onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="danger" loading={busy} onClick={() => void save()}>Reverse voucher</Button></>}>
      <div className="space-y-3">
        <p className="text-[13px] text-ink-soft">The {formatPaise(v.total)} entry is taken out of every ledger and balance. The voucher stays on record, marked as reversed. This cannot be undone; enter a new voucher for the corrected entry.</p>
        {err && <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{err}</p>}
        <TextareaField label="Reason" required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Posted to the wrong month" maxLength={300} />
      </div>
    </Modal>
  );
}
