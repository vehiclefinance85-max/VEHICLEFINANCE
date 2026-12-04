import { RECOVERY_STATUSES, type RecoveryStatus } from "@vfe/shared";
import { cn } from "@/lib/cn";

export const recoveryLabel = (v: string): string => RECOVERY_STATUSES.find((s) => s.value === v)?.label ?? v;

const STYLE: Record<RecoveryStatus, string> = {
  notice_issued: "bg-gray-100 text-ink-soft",
  recovery_pending: "bg-warn-bg text-warn",
  seized: "bg-bad-bg text-bad",
  in_yard: "bg-bad-bg text-bad",
  released: "bg-ok-bg text-ok",
  auctioned: "bg-warn-bg text-warn",
  settled: "bg-gray-100 text-ink-soft",
};

export function RecoveryBadge({ value }: { value: RecoveryStatus }) {
  return <span className={cn("inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium", STYLE[value])}>{recoveryLabel(value)}</span>;
}

export function recoveryActionLabel(to: RecoveryStatus): string {
  switch (to) {
    case "recovery_pending": return "Move to recovery pending";
    case "seized": return "Record seizure";
    case "in_yard": return "Move to yard";
    case "released": return "Release vehicle";
    case "auctioned": return "Record auction";
    case "settled": return "Settle case";
    default: return recoveryLabel(to);
  }
}
