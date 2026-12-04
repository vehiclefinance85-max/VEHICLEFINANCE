import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import type { CatalogEntry, ReportGroup } from "@vfe/shared";
import { PageHeader } from "@/components/PageHeader";
import { ApiError, api } from "@/lib/api";

const GROUPS: ReportGroup[] = ["Customers and vehicles", "Finance", "Collections", "Accounts"];

export function ReportsHubPage() {
  const [reports, setReports] = useState<CatalogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ reports: CatalogEntry[] }>("/reports/catalog")
      .then((r) => setReports(r.reports))
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the reports."));
  }, []);

  return (
    <div>
      <PageHeader title="Reports" description="Operational and financial reports. Each can be filtered, searched and sorted, then printed or exported to PDF, Excel or CSV." />
      {error && <p role="alert" className="mb-3 text-sm text-bad">{error}</p>}
      {!reports && !error && <p className="text-sm text-ink-soft">Loading…</p>}
      {reports && GROUPS.map((g) => {
        const items = reports.filter((r) => r.group === g);
        if (items.length === 0) return null;
        return (
          <section key={g} className="mb-6" aria-labelledby={`g-${g}`}>
            <h2 id={`g-${g}`} className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-soft">{g}</h2>
            <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {items.map((r) => (
                <li key={r.slug}>
                  <Link to={r.path ?? `/reports/${r.slug}`} className="group flex h-full flex-col justify-between rounded border border-line bg-white p-4 hover:border-navy-600">
                    <span>
                      <span className="block text-sm font-medium text-ink">{r.title}</span>
                      <span className="mt-1 block text-xs text-ink-soft">{r.description}</span>
                    </span>
                    <span className="mt-3 inline-flex items-center gap-1 text-xs text-navy-700">Open <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden /></span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
