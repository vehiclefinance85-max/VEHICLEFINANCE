import { useNavigate } from "react-router-dom";
import { Download, Eye, Pencil, Plus, Search } from "lucide-react";
import type { CustomerListRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { DataTable, type Column } from "@/components/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { useServerList, PAGE_SIZE } from "@/hooks/useServerList";
import { ApiError, download } from "@/lib/api";
import { cn } from "@/lib/cn";
import { partyTypeLabel } from "./labels";

export function StatusBadge({ value }: { value: string }) {
  const active = value === "active";
  return <span className={cn("inline-block rounded px-2 py-0.5 text-xs font-medium", active ? "bg-ok-bg text-ok" : "bg-gray-100 text-ink-soft")}>{active ? "Active" : "Inactive"}</span>;
}

export function CustomersPage() {
  const { can, branchId } = useAuth();
  const navigate = useNavigate();
  const list = useServerList<CustomerListRow>("/customers", { key: "createdAt", dir: "desc" });
  const canCreate = can("customers:create");
  const canEdit = can("customers:edit");

  const columns: Column<CustomerListRow>[] = [
    { key: "customerNo", header: "Customer No", sortable: true },
    { key: "partyName", header: "Name", sortable: true },
    { key: "partyType", header: "Type", render: (r) => partyTypeLabel(r.partyType) },
    { key: "mobile", header: "Mobile", sortable: true },
    { key: "villageTown", header: "Village / Town", sortable: true },
    { key: "district", header: "District", sortable: true },
    { key: "status", header: "Status", sortable: true, render: (r) => <StatusBadge value={r.status} /> },
  ];

  const exportCsv = async () => {
    try {
      await download(`/customers/export?${list.exportQuery()}`, "customers.csv");
    } catch (e) {
      list.setError(e instanceof ApiError ? e.message : "Could not export.");
    }
  };

  return (
    <div>
      <PageHeader
        title="Customer Management"
        description="Register customers with their address, identity documents and guarantors. Open a customer to see the full profile. Aadhaar and PAN are masked everywhere unless an authorised user reveals them."
        actions={
          <>
            {can("customers:export") && (
              <Button variant="secondary" onClick={() => void exportCsv()} disabled={!branchId}>
                <Download className="h-4 w-4" /> Export CSV
              </Button>
            )}
            {canCreate && (
              <Button onClick={() => navigate("/customers/new")} disabled={!branchId}>
                <Plus className="h-4 w-4" /> New customer
              </Button>
            )}
          </>
        }
      />

      {list.error && (
        <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">
          {list.error}
        </p>
      )}

      {!branchId ? (
        <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar to see its customers.</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-ink-faint" aria-hidden />
              <input
                type="search"
                aria-label="Search customers"
                placeholder="Name, customer no, mobile, village, or exact Aadhaar / PAN"
                value={list.search}
                onChange={(e) => list.setSearch(e.target.value)}
                className="h-8 w-[30rem] max-w-full rounded border border-line bg-white pl-8 pr-3 text-xs placeholder:text-ink-faint"
              />
            </div>
            <select aria-label="Filter by status" value={list.status} onChange={(e) => list.setStatus(e.target.value)} className="h-8 rounded border border-line bg-white px-2 text-xs">
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>

          <DataTable<CustomerListRow>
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
                ? { title: "No matching customers", hint: "Try a different search or clear the filters." }
                : {
                    title: "No customers yet",
                    hint: canCreate ? "Register the first customer to get started." : "No customers have been registered in this branch.",
                    action: canCreate ? (
                      <Button className="mt-1" onClick={() => navigate("/customers/new")}>
                        <Plus className="h-4 w-4" /> New customer
                      </Button>
                    ) : undefined,
                  }
            }
            rowActions={(r) => (
              <span className="inline-flex gap-1">
                <Button variant="ghost" className="h-7 px-2" aria-label={`View ${r.partyName}`} title="View profile" onClick={() => navigate(`/customers/${r.id}`)}>
                  <Eye className="h-4 w-4" />
                </Button>
                {canEdit && (
                  <Button variant="ghost" className="h-7 px-2" aria-label={`Edit ${r.partyName}`} title="Edit" onClick={() => navigate(`/customers/${r.id}/edit`)}>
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
