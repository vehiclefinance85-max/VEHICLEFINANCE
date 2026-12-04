import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Pencil, Trash2 } from "lucide-react";
import type { VehicleDetail } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { RecoveryHistory } from "@/modules/recovery/RecoveryHistory";
import { FinanceHistory } from "@/modules/finance/FinanceHistory";
import { PageHeader } from "@/components/PageHeader";
import { Detail, Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { ApiError, api } from "@/lib/api";
import { StatusBadge } from "@/modules/customers/CustomersPage";
import { formatDate } from "@/modules/customers/labels";
import { InsuranceBadge, categoryLabel, conditionLabel, vehicleTypeLabel } from "./labels";
import { DocumentsPanel } from "@/components/DocumentsPanel";

export function VehicleProfilePage() {
  const { id } = useParams();
  const { can, branchId } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [vehicle, setVehicle] = useState<VehicleDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>((location.state as { notice?: string } | null)?.notice ?? null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!id || !branchId) return;
    try {
      const r = await api<{ vehicle: VehicleDetail }>(`/vehicles/${id}`);
      setVehicle(r.vehicle);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load the vehicle.");
    } finally {
      setLoading(false);
    }
  }, [id, branchId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  if (loading) return <p className="text-ink-faint">Loading…</p>;
  if (error || !vehicle) {
    return (
      <div>
        <PageHeader title="Vehicle" description={error ?? "Vehicle not found."} />
        <Link to="/vehicles" className="text-xs text-navy-700 hover:underline">
          Back to vehicles
        </Link>
      </div>
    );
  }

  const remove = async () => {
    setBusy(true);
    try {
      await api(`/vehicles/${vehicle.id}`, { method: "DELETE" });
      navigate("/vehicles", { replace: true });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not delete the vehicle.");
      setConfirmDelete(false);
      setBusy(false);
    }
  };

  return (
    <div className="max-w-4xl">
      <Link to="/vehicles" className="mb-3 inline-flex items-center gap-1 text-xs text-ink-soft hover:text-ink">
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> All vehicles
      </Link>
      <PageHeader
        title={`${vehicle.manufacturer} ${vehicle.model}`}
        description={`Vehicle ${vehicle.vehicleNo} · ${vehicle.registrationNo ?? "not yet registered"} · ${categoryLabel(vehicle.category)}`}
        actions={
          <>
            <StatusBadge value={vehicle.status} />
            {can("vehicles:edit") && (
              <Button variant="secondary" onClick={() => navigate(`/vehicles/${vehicle.id}/edit`)}>
                <Pencil className="h-4 w-4" /> Edit
              </Button>
            )}
            {can("vehicles:delete") && (
              <Button variant="secondary" className="text-bad" onClick={() => setConfirmDelete(true)}>
                <Trash2 className="h-4 w-4" /> Delete
              </Button>
            )}
          </>
        }
      />

      {notice && (
        <p role="status" className="mb-3 rounded bg-ok-bg px-3 py-2 text-xs text-ok">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">
          {error}
        </p>
      )}

      <div className="space-y-5">
        <Section title="Vehicle details">
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
            <Detail label="Category">{categoryLabel(vehicle.category)}</Detail>
            <Detail label="Manufacturer">{vehicle.manufacturer}</Detail>
            <Detail label="Model">{vehicle.model}</Detail>
            <Detail label="Number of wheels">{vehicle.wheels}</Detail>
            <Detail label="Vehicle type">{vehicleTypeLabel(vehicle.vehicleType)}</Detail>
            <Detail label="Condition">{conditionLabel(vehicle.condition)}</Detail>
          </dl>
        </Section>

        <Section title="Identification">
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
            <Detail label="Registration number">{vehicle.registrationNo}</Detail>
            <Detail label="Engine number">
              <span className="font-mono">{vehicle.engineNo}</span>
            </Detail>
            <Detail label="Chassis number">
              <span className="font-mono">{vehicle.chassisNo}</span>
            </Detail>
          </dl>
        </Section>

        <Section title="Insurance">
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
            <Detail label="Insurance due date">{formatDate(vehicle.insuranceDueDate)}</Detail>
            <Detail label="Position">
              <InsuranceBadge days={vehicle.insuranceDays} />
            </Detail>
          </dl>
          {vehicle.status === "inactive" && <p className="mt-3 text-xs text-ink-faint">This vehicle is inactive, so it is left out of insurance reminders.</p>}
        </Section>

        <Section title="Customer and dealer">
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
            <Detail label="Customer">
              {vehicle.customerId ? (
                can("customers:view") ? (
                  <Link to={`/customers/${vehicle.customerId}`} className="text-navy-700 hover:underline">
                    {vehicle.customerName} <span className="text-ink-faint">· {vehicle.customerNo}</span>
                  </Link>
                ) : (
                  vehicle.customerName
                )
              ) : null}
            </Detail>
            <Detail label="Dealer">{vehicle.dealerName}</Detail>
          </dl>
        </Section>

        <FinanceHistory vehicleId={vehicle.id} canStart={vehicle.status === "active"} />
        <RecoveryHistory vehicleId={vehicle.id} canStart={false} />
        <DocumentsPanel entityType="vehicle" entityId={vehicle.id} canEdit={can("vehicles:edit")} defaultCategory="rc_book" />
      </div>

      {confirmDelete && (
        <Modal
          title="Delete vehicle?"
          width="sm"
          onClose={() => setConfirmDelete(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
                Cancel
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void remove()}>
                Delete
              </Button>
            </>
          }
        >
          <p className="text-[13px] text-ink-soft">
            This permanently removes <span className="font-medium text-ink">{vehicle.vehicleNo}</span>. A vehicle that has finance accounts cannot be deleted; mark it inactive instead.
          </p>
        </Modal>
      )}
    </div>
  );
}
