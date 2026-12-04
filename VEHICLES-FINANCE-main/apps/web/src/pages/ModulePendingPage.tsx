import { useLocation } from "react-router-dom";
import { Hammer } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { NAV, routeTitle } from "@/navigation";

const PHASE: Record<string, string> = {
  dashboard: "Phase 3",
  master: "Phase 4",
  customers: "Phase 5",
  vehicles: "Phase 6",
  finance: "Phase 7",
  transactions: "Phase 8",
  collections: "Phase 8",
  accounting: "Phase 9",
  reports: "Phase 10",
  administration: "Phase 11",
  settings: "Phase 11",
};

/** Honest placeholder for modules not built yet. It contains no controls, so nothing here pretends to work. */
export function ModulePendingPage() {
  const { pathname } = useLocation();
  const { title } = routeTitle(pathname);
  const item = NAV.find((n) => pathname.startsWith(n.to));
  return (
    <div>
      <PageHeader title={title} {...(item ? { description: item.description } : {})} />
      <div className="flex items-center gap-3 rounded border border-dashed border-line bg-white p-6 text-ink-soft">
        <Hammer className="h-5 w-5 shrink-0 text-ink-faint" aria-hidden />
        <p className="text-sm">This module has not been built yet. It is scheduled for {item ? PHASE[item.module] : "a later phase"}.</p>
      </div>
    </div>
  );
}
