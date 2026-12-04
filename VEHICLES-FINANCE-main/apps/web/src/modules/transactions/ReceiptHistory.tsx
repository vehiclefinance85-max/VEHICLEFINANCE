import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Plus } from "lucide-react";
import { formatPaise, type ReceiptListRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { Section } from "@/components/Section";
import { ApiError, api } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";
import { ReceiptBadge, modeLabel } from "./labels";

/** Receipts taken against one finance account, shown on the account profile. */
export function ReceiptHistory({ accountId, canReceive, refreshKey }: { accountId: string; canReceive: boolean; refreshKey?: string }) {
  const { can, branchId } = useAuth();
  const [rows, setRows] = useState<ReceiptListRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const view = can("transactions:view");

  useEffect(() => {
    if (!view || !branchId) return;
    let cancelled = false;
    api<{ rows: ReceiptListRow[] }>(`/transactions/receipts?accountId=${accountId}&pageSize=100&sort=receiptDate&dir=desc`)
      .then((r) => !cancelled && setRows(r.rows))
      .catch((e) => !cancelled && setError(e instanceof ApiError ? e.message : "Could not load receipts."));
    return () => { cancelled = true; };
  }, [accountId, view, branchId, refreshKey]);

  const action = canReceive && can("transactions:create") ? (
    <Link to={`/transactions/receipts/new?accountId=${accountId}`} className="inline-flex items-center gap-1 text-xs font-medium text-navy-700 hover:underline">
      <Plus className="h-3.5 w-3.5" aria-hidden /> Receive payment
    </Link>
  ) : undefined;

  return (
    <Section title="Receipts" actions={action}>
      {!view ? <p className="text-[13px] text-ink-soft">Your role cannot view receipts.</p>
        : error ? <p role="alert" className="text-xs text-bad">{error}</p>
        : rows === null ? <p className="text-xs text-ink-faint">Loading…</p>
        : rows.length === 0 ? <p className="text-[13px] text-ink-soft">No payments have been received on this account yet.</p>
        : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="text-xs text-ink-soft"><tr><th scope="col" className="py-1.5 text-left font-medium">Receipt</th><th scope="col" className="py-1.5 text-left font-medium">Date</th><th scope="col" className="py-1.5 text-left font-medium">Mode</th><th scope="col" className="py-1.5 text-right font-medium">Amount</th><th scope="col" className="py-1.5 pl-4 text-left font-medium">Status</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t border-line">
                    <td className="py-1.5"><Link className="text-navy-700 hover:underline" to={`/transactions/receipts/${r.id}`}>{r.receiptNo}</Link></td>
                    <td className="py-1.5">{formatDate(r.receiptDate)}</td>
                    <td className="py-1.5">{modeLabel(r.paymentMode)}</td>
                    <td className="py-1.5 text-right tabular-nums">{formatPaise(r.amount)}</td>
                    <td className="py-1.5 pl-4"><ReceiptBadge value={r.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </Section>
  );
}
