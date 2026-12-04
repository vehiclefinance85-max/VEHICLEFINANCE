import { FINANCE_STATUSES, FREQUENCIES, INTEREST_METHODS, PAYMENT_MODES, type FinanceStatus, type InstallmentState, type StoredFinanceStatus } from "@vfe/shared";
import { cn } from "@/lib/cn";

const find = (items: readonly { value: string; label: string }[], v: string | null | undefined): string => (v ? (items.find((i) => i.value === v)?.label ?? v) : "");

export const frequencyLabel = (v: string): string => find(FREQUENCIES, v);
export const methodLabel = (v: string): string => find(INTEREST_METHODS, v);
export const paymentModeLabel = (v: string): string => find(PAYMENT_MODES, v);
export const statusLabel = (v: string): string => find(FINANCE_STATUSES, v);

const STATUS_STYLE: Record<FinanceStatus, string> = {
  pending: "bg-gray-100 text-ink-soft",
  active: "bg-ok-bg text-ok",
  overdue: "bg-bad-bg text-bad",
  closed: "bg-gray-100 text-ink-soft",
  defaulted: "bg-bad-bg text-bad",
  seized: "bg-warn-bg text-warn",
};

export function FinanceStatusBadge({ value }: { value: FinanceStatus | StoredFinanceStatus }) {
  return <span className={cn("inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium", STATUS_STYLE[value])}>{statusLabel(value)}</span>;
}

const INSTALLMENT_STYLE: Record<InstallmentState, string> = {
  paid: "bg-ok-bg text-ok",
  partial: "bg-warn-bg text-warn",
  overdue: "bg-bad-bg text-bad",
  upcoming: "bg-gray-100 text-ink-soft",
};
const INSTALLMENT_TEXT: Record<InstallmentState, string> = { paid: "Paid", partial: "Part paid", overdue: "Overdue", upcoming: "Upcoming" };

export function InstallmentBadge({ state }: { state: InstallmentState }) {
  return <span className={cn("inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium", INSTALLMENT_STYLE[state])}>{INSTALLMENT_TEXT[state]}</span>;
}

/** Label for the button that performs a status move. */
export function transitionLabel(from: StoredFinanceStatus, to: StoredFinanceStatus): string {
  if (to === "active") return from === "pending" ? "Activate account" : "Reinstate";
  if (to === "defaulted") return "Mark as defaulted";
  if (to === "seized") return "Mark as seized";
  return "Close account";
}
