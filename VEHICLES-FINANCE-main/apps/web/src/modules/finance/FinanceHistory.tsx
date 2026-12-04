import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Plus } from "lucide-react";
import { formatPaise, type FinanceListRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { Section } from "@/components/Section";
import { ApiError, api } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";
import { FinanceStatusBadge } from "./labels";

/** Finance accounts of one customer or one vehicle, shown on their profile pages. */
export function FinanceHistory({ customerId, vehicleId, canStart }: { customerId?: string; vehicleId?: string; canStart: boolean }) {
  const { can, branchId } = useAuth();
  const [rows, setRows] = useState<FinanceListRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const view = can("finance:view");

  useEffect(() => {
    if (!view || !branchId) return;
    let cancelled = false;
    const q = new URLSearchParams({ pageSize: "100", sort: "financeDate", dir: "desc" });
    if (customerId) q.set("customerId", customerId);
    if (vehicleId) q.set("vehicleId", vehicleId);
    api<{ rows: FinanceListRow[] }>(`/finance/accounts?${q}`)
      .then((r) => !cancelled && setRows(r.rows))
      .catch((e) => !cancelled && setError(e instanceof ApiError ? e.message : "Could not load finance accounts."));
    return () => {
      cancelled = true;
    };
  }, [customerId, vehicleId, view, branchId]);

  const start = new URLSearchParams();
  if (customerId) start.set("customerId", customerId);
  if (vehicleId) start.set("vehicleId", vehicleId);

  const action =
    canStart && can("finance:create") ? (
      <Link to={`/finance/accounts/new?${start}`} className="inline-flex items-center gap-1 text-xs font-medium text-navy-700 hover:underline">
        <Plus className="h-3.5 w-3.5" aria-hidden /> New finance account
      </Link>
    ) : undefined;

  return (
    <Section title="Finance history" actions={action}>
      {!view ? (
        <p className="text-[13px] text-ink-soft">Your role cannot view finance accounts.</p>
      ) : error ? (
        <p role="alert" className="text-xs text-bad">
          {error}
        </p>
      ) : rows === null ? (
        <p className="text-[13px] text-ink-faint">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-[13px] text-ink-soft">No finance accounts yet.</p>
      ) : (
        <div className="-m-5 overflow-auto">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead className="bg-gray-50">
              <tr>
                {["Account", customerId ? "Vehicle" : "Customer", "Finance date", "Finance amount", "Outstanding", "Status"].map((h, i) => (
                  <th key={h} scope="col" className={`border-b border-line px-4 py-2 text-xs font-medium text-ink-soft ${i === 3 || i === 4 ? "text-right" : ""}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="border-b border-line px-4 py-2">
                    <Link to={`/finance/accounts/${r.id}`} className="text-navy-700 hover:underline">
                      {r.accountNo}
                    </Link>
                  </td>
                  <td className="border-b border-line px-4 py-2">{customerId ? `${r.vehicleLabel} · ${r.registrationNo ?? r.vehicleNo}` : r.customerName}</td>
                  <td className="border-b border-line px-4 py-2">{formatDate(r.financeDate)}</td>
                  <td className="border-b border-line px-4 py-2 text-right tabular-nums">{formatPaise(r.financeAmount)}</td>
                  <td className="border-b border-line px-4 py-2 text-right tabular-nums">{r.storedStatus === "closed" || r.storedStatus === "pending" ? "—" : formatPaise(r.outstanding)}</td>
                  <td className="border-b border-line px-4 py-2">
                    <FinanceStatusBadge value={r.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
