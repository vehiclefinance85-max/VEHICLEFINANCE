import { useEffect, useState } from "react";
import { LEDGER_NATURES, formatPaise, type LedgerNature, type VoucherType } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { todayIST } from "@/modules/transactions/labels";

export const natureLabel = (v: string): string => LEDGER_NATURES.find((n) => n.value === v)?.label ?? v;

export { todayIST };

export function VoucherBadge({ value }: { value: "posted" | "reversed" }) {
  return (
    <span className={cn("inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium", value === "posted" ? "bg-ok-bg text-ok" : "bg-bad-bg text-bad")}>
      {value === "posted" ? "Posted" : "Reversed"}
    </span>
  );
}

/** A balance shown with its side. A negative balance has gone to the opposite side of the account's normal one. */
export function balanceText(balance: number, side: "dr" | "cr"): string {
  const s = balance >= 0 ? side : side === "dr" ? "cr" : "dr";
  return `${formatPaise(Math.abs(balance))} ${s === "dr" ? "Dr" : "Cr"}`;
}

export const voucherPath = (id: string): string => `/transactions/vouchers/${id}`;
export type { LedgerNature, VoucherType };

export const dateInput = "h-8 rounded border border-line bg-white px-2 text-xs";

export interface AccountOption { id: string; code: string; name: string; nature: string; kind: string; isSystem: boolean }
export const optionLabel = (a: { code: string; name: string }): string => `${a.code} — ${a.name}`;

/** Active ledger accounts, for the pickers on the ledger and voucher screens. */
export function useAccountOptions(): { options: AccountOption[] } {
  const { branchId } = useAuth();
  const [options, setOptions] = useState<AccountOption[]>([]);
  useEffect(() => {
    let cancelled = false;
    api<{ accounts: AccountOption[] }>("/accounting/accounts/options").then((r) => !cancelled && setOptions(r.accounts)).catch(() => !cancelled && setOptions([]));
    return () => { cancelled = true; };
  }, [branchId]);
  return { options };
}
