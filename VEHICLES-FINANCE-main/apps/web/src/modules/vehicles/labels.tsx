import { VEHICLE_CATEGORIES, VEHICLE_CONDITIONS, VEHICLE_TYPES, insuranceStatus } from "@vfe/shared";
import { cn } from "@/lib/cn";

const find = (items: readonly { value: string; label: string }[], v: string | null | undefined): string => (v ? (items.find((i) => i.value === v)?.label ?? v) : "");

export const categoryLabel = (v: string | null | undefined): string => find(VEHICLE_CATEGORIES, v);
export const vehicleTypeLabel = (v: string | null | undefined): string => find(VEHICLE_TYPES, v);
export const conditionLabel = (v: string | null | undefined): string => find(VEHICLE_CONDITIONS, v);
export const wheelsFor = (category: string): number | undefined => VEHICLE_CATEGORIES.find((c) => c.value === category)?.wheels;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Plain-language description of how far the insurance due date is. */
export function insuranceText(days: number | null | undefined): string {
  const s = insuranceStatus(days);
  if (s === "missing" || days === null || days === undefined) return "Not recorded";
  if (s === "expired") return `Expired ${plural(-days, "day")} ago`;
  if (days === 0) return "Due today";
  if (s === "due_soon") return `Due in ${plural(days, "day")}`;
  return `Valid for ${plural(days, "day")}`;
}

const styles = {
  expired: "bg-bad-bg text-bad",
  due_soon: "bg-warn-bg text-warn",
  valid: "bg-ok-bg text-ok",
  missing: "bg-gray-100 text-ink-soft",
} as const;

export function InsuranceBadge({ days }: { days: number | null | undefined }) {
  const s = insuranceStatus(days);
  return <span className={cn("inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium", styles[s])}>{insuranceText(days)}</span>;
}
