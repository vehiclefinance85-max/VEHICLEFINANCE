import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Download, Eye, Pencil, Plus, Search } from "lucide-react";
import { INSURANCE_DUE_SOON_DAYS, VEHICLE_CATEGORIES, type InsuranceSummary, type VehicleListRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { DataTable, type Column } from "@/components/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { PAGE_SIZE, useServerList } from "@/hooks/useServerList";
import { ApiError, api, download } from "@/lib/api";
import { cn } from "@/lib/cn";
import { StatusBadge } from "@/modules/customers/CustomersPage";
import { formatDate } from "@/modules/customers/labels";
import { InsuranceBadge, categoryLabel } from "./labels";

export function VehiclesPage() {
  const { can, branchId } = useAuth();
  const navigate = useNavigate();
  const [category, setCategory] = useState("");
  const [params] = useSearchParams();
  const [insurance, setInsurance] = useState(["expired", "due_soon", "valid"].includes(params.get("insurance") ?? "") ? params.get("insurance")! : "");
  const [summary, setSummary] = useState<InsuranceSummary | null>(null);
  const list = useServerList<VehicleListRow>("/vehicles", { key: "createdAt", dir: "desc" }, { category, insurance });
  const canCreate = can("vehicles:create");
  const canEdit = can("vehicles:edit");

  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    api<InsuranceSummary>("/vehicles/insurance-summary")
      .then((s) => !cancelled && setSummary(s))
      .catch(() => !cancelled && setSummary(null));
    return () => {
      cancelled = true;
    };
  }, [branchId, list.rows]);

  const columns: Column<VehicleListRow>[] = [
    { key: "vehicleNo", header: "Vehicle No", sortable: true },
    { key: "registrationNo", header: "Registration", sortable: true, render: (r) => r.registrationNo ?? <span className="text-ink-faint">Not registered</span> },
    { key: "manufacturer", header: "Vehicle", sortable: true, render: (r) => `${r.manufacturer} ${r.model}` },
    { key: "category", header: "Category", sortable: true, render: (r) => categoryLabel(r.category) },
    {
      key: "customerName",
      header: "Customer",
      sortable: true,
      render: (r) =>
        r.customerId && can("customers:view") ? (
          <Link to={`/customers/${r.customerId}`} className="text-navy-700 hover:underline">
            {r.customerName}
          </Link>
        ) : (
          (r.customerName ?? <span className="text-ink-faint">Not linked</span>)
        ),
    },
    {
      key: "insuranceDueDate",
      header: "Insurance",
      sortable: true,
      render: (r) =>
        r.insuranceDueDate ? (
          <span className="inline-flex flex-wrap items-center gap-2">
            <span className="tabular-nums">{formatDate(r.insuranceDueDate)}</span>
            {r.insuranceDays !== null && r.insuranceDays <= INSURANCE_DUE_SOON_DAYS && <InsuranceBadge days={r.insuranceDays} />}
          </span>
        ) : (
          <span className="text-ink-faint">Not recorded</span>
        ),
    },
    { key: "status", header: "Status", sortable: true, render: (r) => <StatusBadge value={r.status} /> },
  ];

  const exportCsv = async () => {
    try {
      await download(`/vehicles/export?${list.exportQuery()}`, "vehicles.csv");
    } catch (e) {
      list.setError(e instanceof ApiError ? e.message : "Could not export.");
    }
  };

  const chip = (value: string, text: string, tone: string) => (
    <button
      type="button"
      onClick={() => setInsurance(insurance === value ? "" : value)}
      aria-pressed={insurance === value}
      className={cn("rounded border px-3 py-1.5 text-xs font-medium", tone, insurance === value ? "ring-2 ring-navy-600 ring-offset-1" : "hover:brightness-95")}
    >
      {text}
    </button>
  );

  return (
    <div>
      <PageHeader
        title="Vehicle Management"
        description={`Register vehicles, link them to customers and track insurance renewals. Insurance that has expired or is due within ${INSURANCE_DUE_SOON_DAYS} days is flagged.`}
        actions={
          <>
            {can("vehicles:export") && (
              <Button variant="secondary" onClick={() => void exportCsv()} disabled={!branchId}>
                <Download className="h-4 w-4" /> Export CSV
              </Button>
            )}
            {canCreate && (
              <Button onClick={() => navigate("/vehicles/new")} disabled={!branchId}>
                <Plus className="h-4 w-4" /> New vehicle
              </Button>
            )}
          </>
        }
      />

      {summary && (summary.expired > 0 || summary.dueSoon > 0) && (
        <div className="mb-3 flex flex-wrap items-center gap-2" aria-label="Insurance alerts">
          {summary.expired > 0 && chip("expired", `${summary.expired} insurance expired`, "border-bad/30 bg-bad-bg text-bad")}
          {summary.dueSoon > 0 && chip("due_soon", `${summary.dueSoon} due within ${INSURANCE_DUE_SOON_DAYS} days`, "border-warn/30 bg-warn-bg text-warn")}
        </div>
      )}

      {list.error && (
        <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">
          {list.error}
        </p>
      )}

      {!branchId ? (
        <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar to see its vehicles.</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-ink-faint" aria-hidden />
              <input
                type="search"
                aria-label="Search vehicles"
                placeholder="Registration, chassis, engine, make, model or customer"
                value={list.search}
                onChange={(e) => list.setSearch(e.target.value)}
                className="h-8 w-[30rem] max-w-full rounded border border-line bg-white pl-8 pr-3 text-xs placeholder:text-ink-faint"
              />
            </div>
            <select aria-label="Filter by category" value={category} onChange={(e) => setCategory(e.target.value)} className="h-8 rounded border border-line bg-white px-2 text-xs">
              <option value="">All categories</option>
              {VEHICLE_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            <select aria-label="Filter by insurance" value={insurance} onChange={(e) => setInsurance(e.target.value)} className="h-8 rounded border border-line bg-white px-2 text-xs">
              <option value="">Any insurance</option>
              <option value="expired">Expired</option>
              <option value="due_soon">Due within {INSURANCE_DUE_SOON_DAYS} days</option>
              <option value="valid">Valid</option>
              <option value="missing">Not recorded</option>
            </select>
            <select aria-label="Filter by status" value={list.status} onChange={(e) => list.setStatus(e.target.value)} className="h-8 rounded border border-line bg-white px-2 text-xs">
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>

          <DataTable<VehicleListRow>
            columns={columns}
            rows={list.rows}
            rowKey={(r) => r.id}
            loading={list.loading}
            total={list.total}
            page={list.page}
            pageSize={PAGE_SIZE}
            onPage={list.setPage}
            sort={list.sort}
            onSort={list.onSort}
            empty={
              list.filtered
                ? { title: "No matching vehicles", hint: "Try a different search or clear the filters." }
                : {
                    title: "No vehicles yet",
                    hint: canCreate ? "Register the first vehicle to get started." : "No vehicles have been registered in this branch.",
                    action: canCreate ? (
                      <Button className="mt-1" onClick={() => navigate("/vehicles/new")}>
                        <Plus className="h-4 w-4" /> New vehicle
                      </Button>
                    ) : undefined,
                  }
            }
            rowActions={(r) => (
              <span className="inline-flex gap-1">
                <Button variant="ghost" className="h-7 px-2" aria-label={`View ${r.vehicleNo}`} title="View" onClick={() => navigate(`/vehicles/${r.id}`)}>
                  <Eye className="h-4 w-4" />
                </Button>
                {canEdit && (
                  <Button variant="ghost" className="h-7 px-2" aria-label={`Edit ${r.vehicleNo}`} title="Edit" onClick={() => navigate(`/vehicles/${r.id}/edit`)}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                )}
              </span>
            )}
          />
        </>
      )}
    </div>
  );
}
