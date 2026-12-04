import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Plus } from "lucide-react";
import { formatPaise, type RecoveryListRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { Section } from "@/components/Section";
import { ApiError, api } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";
import { RecoveryBadge } from "./labels";

/** Recovery cases of one finance account or one vehicle. Hidden from roles that cannot view finance. */
export function RecoveryHistory({ accountId, vehicleId, canStart }: { accountId?: string; vehicleId?: string; canStart: boolean }) {
  const { can, branchId } = useAuth();
  const [rows, setRows] = useState<RecoveryListRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const view = can("finance:view");
  useEffect(() => {
    if (!view || !branchId) return;
    let cancelled = false;
    const q = new URLSearchParams({ pageSize: "50", sort: "noticeDate", dir: "desc" });
    if (accountId) q.set("accountId", accountId);
    if (vehicleId) q.set("vehicleId", vehicleId);
    api<{ rows: RecoveryListRow[] }>(`/recovery/cases?${q}`)
      .then((r) => !cancelled && setRows(r.rows))
      .catch((e) => !cancelled && setError(e instanceof ApiError ? e.message : "Could not load recovery cases."));
    return () => { cancelled = true; };
  }, [accountId, vehicleId, view, branchId]);

  if (!view) return null;
  const hasOpen = rows?.some((r) => r.status !== "released" && r.status !== "settled") ?? false;
  const action =
    canStart && accountId && can("finance:create") && !hasOpen ? (
      <Link to={`/finance/recovery/new?accountId=${accountId}`} className="inline-flex items-center gap-1 text-xs font-medium text-navy-700 hover:underline">
        <Plus className="h-3.5 w-3.5" aria-hidden /> Start recovery case
      </Link>
    ) : undefined;
  return (
    <Section title="Recovery" actions={action}>
      {error ? (
        <p role="alert" className="text-xs text-bad">{error}</p>
      ) : rows === null ? (
        <p className="text-[13px] text-ink-faint">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-[13px] text-ink-soft">No recovery cases.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 text-[13px]">
              <Link to={`/finance/recovery/${r.id}`} className="text-navy-700 hover:underline">{r.caseNo}</Link>
              <RecoveryBadge value={r.status} />
              <span className="text-ink-faint">notice {formatDate(r.noticeDate)} · outstanding {formatPaise(r.outstanding)}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
