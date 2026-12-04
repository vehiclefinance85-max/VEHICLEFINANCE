import { PAYMENT_MODES, type ReceiptStatus } from "@vfe/shared";
import { cn } from "@/lib/cn";

export const modeLabel = (v: string): string => PAYMENT_MODES.find((m) => m.value === v)?.label ?? v;

/** Today's date in India, as YYYY-MM-DD, regardless of the browser's own time zone. */
export const todayIST = (): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

export const daysFromToday = (days: number): string => {
  const [y, m, d] = todayIST().split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

export function ReceiptBadge({ value }: { value: ReceiptStatus }) {
  return (
    <span className={cn("inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium", value === "posted" ? "bg-ok-bg text-ok" : "bg-bad-bg text-bad")}>
      {value === "posted" ? "Posted" : "Reversed"}
    </span>
  );
}
