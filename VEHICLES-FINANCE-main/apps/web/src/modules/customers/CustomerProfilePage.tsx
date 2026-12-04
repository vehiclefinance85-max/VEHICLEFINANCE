import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Eye, EyeOff, Pencil, Plus, Trash2 } from "lucide-react";
import type { CustomerDetail, GuarantorDetail, VehicleListRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { FinanceHistory } from "@/modules/finance/FinanceHistory";
import { PageHeader } from "@/components/PageHeader";
import { Detail, Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { ApiError, api } from "@/lib/api";
import { InsuranceBadge, categoryLabel } from "@/modules/vehicles/labels";
import { StatusBadge } from "./CustomersPage";
import { GuarantorForm } from "./GuarantorForm";
import { formatDate, formatIdValue, genderLabel, idTypeLabel, partyTypeLabel } from "./labels";
import { DocumentsPanel } from "@/components/DocumentsPanel";

const REVEAL_SECONDS = 30;

/** Masked identifier with an optional "Show" button. A revealed value hides itself again after 30 seconds. */
function MaskedId({ label, masked, type, path, canReveal }: { label: string; masked: string | null; type: string; path: string; canReveal: boolean }) {
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (value === null) return;
    const t = setTimeout(() => setValue(null), REVEAL_SECONDS * 1000);
    return () => clearTimeout(t);
  }, [value]);

  if (!masked) return <Detail label={label}>{null}</Detail>;

  const reveal = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ value: string }>(path, { body: { field: type } });
      setValue(r.value);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not reveal the number.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Detail label={label}>
      <span className="inline-flex flex-wrap items-center gap-2">
        <span className="font-mono tabular-nums">{value ? formatIdValue(type, value) : masked}</span>
        {canReveal &&
          (value ? (
            <button type="button" onClick={() => setValue(null)} className="inline-flex items-center gap-1 text-xs text-navy-700 hover:underline">
              <EyeOff className="h-3.5 w-3.5" aria-hidden /> Hide
            </button>
          ) : (
            <button type="button" disabled={busy} onClick={() => void reveal()} className="inline-flex items-center gap-1 text-xs text-navy-700 hover:underline disabled:opacity-50">
              <Eye className="h-3.5 w-3.5" aria-hidden /> {busy ? "Showing…" : "Show"}
            </button>
          ))}
        {error && <span className="text-xs text-bad">{error}</span>}
      </span>
    </Detail>
  );
}

export function CustomerProfilePage() {
  const { id } = useParams();
  const { can, branchId } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [customer, setCustomer] = useState<CustomerDetail | null>(null);
  const [guarantors, setGuarantors] = useState<GuarantorDetail[]>([]);
  const [vehicles, setVehicles] = useState<VehicleListRow[] | null>(null);
  const [canReveal, setCanReveal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>((location.state as { notice?: string } | null)?.notice ?? null);
  const [gForm, setGForm] = useState<{ record: GuarantorDetail | null } | null>(null);
  const [gDelete, setGDelete] = useState<GuarantorDetail | null>(null);
  const [cDelete, setCDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!id || !branchId) return;
    try {
      const r = await api<{ customer: CustomerDetail; guarantors: GuarantorDetail[]; canReveal: boolean }>(`/customers/${id}`);
      setCustomer(r.customer);
      setGuarantors(r.guarantors);
      setCanReveal(r.canReveal);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load the customer.");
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

  const canSeeVehicles = can("vehicles:view");
  useEffect(() => {
    if (!id || !branchId || !canSeeVehicles) return;
    let cancelled = false;
    api<{ rows: VehicleListRow[] }>(`/vehicles?customerId=${id}&pageSize=50&sort=createdAt&dir=desc`)
      .then((r) => !cancelled && setVehicles(r.rows))
      .catch(() => !cancelled && setVehicles([]));
    return () => {
      cancelled = true;
    };
  }, [id, branchId, canSeeVehicles]);

  if (loading) return <p className="text-ink-faint">Loading…</p>;
  if (error || !customer) {
    return (
      <div>
        <PageHeader title="Customer" description={error ?? "Customer not found."} />
        <Link to="/customers" className="text-xs text-navy-700 hover:underline">
          Back to customers
        </Link>
      </div>
    );
  }

  const canEdit = can("customers:edit");
  const address = [customer.doorNo, customer.street, customer.villageTown, customer.mandal, customer.district, customer.state, customer.pinCode].filter(Boolean).join(", ");

  const removeGuarantor = async () => {
    if (!gDelete) return;
    setBusy(true);
    try {
      await api(`/customers/${customer.id}/guarantors/${gDelete.id}`, { method: "DELETE" });
      setNotice("Guarantor removed.");
      setGDelete(null);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not remove the guarantor.");
      setGDelete(null);
    } finally {
      setBusy(false);
    }
  };

  const removeCustomer = async () => {
    setBusy(true);
    try {
      await api(`/customers/${customer.id}`, { method: "DELETE" });
      navigate("/customers", { replace: true });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not delete the customer.");
      setCDelete(false);
      setBusy(false);
    }
  };

  return (
    <div className="max-w-4xl">
      <Link to="/customers" className="mb-3 inline-flex items-center gap-1 text-xs text-ink-soft hover:text-ink">
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> All customers
      </Link>
      <PageHeader
        title={customer.partyName}
        description={`Customer ${customer.customerNo} · ${partyTypeLabel(customer.partyType)} · registered ${formatDate(customer.createdAt)}`}
        actions={
          <>
            <StatusBadge value={customer.status} />
            {canEdit && (
              <Button variant="secondary" onClick={() => navigate(`/customers/${customer.id}/edit`)}>
                <Pencil className="h-4 w-4" /> Edit
              </Button>
            )}
            {can("customers:delete") && (
              <Button variant="secondary" className="text-bad" onClick={() => setCDelete(true)}>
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

      <div className="space-y-5">
        <Section title="Personal information">
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
            <Detail label="Party name">{customer.partyName}</Detail>
            <Detail label="Father / husband name">{customer.relationName}</Detail>
            <Detail label="Gender">{genderLabel(customer.gender)}</Detail>
            <Detail label="Date of birth">{formatDate(customer.dob)}</Detail>
            <Detail label="Age">{customer.age !== null ? `${customer.age} years` : null}</Detail>
            <Detail label="Occupation">{customer.occupation}</Detail>
          </dl>
        </Section>

        <Section title="Contact">
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
            <div className="sm:col-span-3">
              <Detail label="Address">{address}</Detail>
            </div>
            <Detail label="Mobile">{customer.mobile}</Detail>
            <Detail label="Residential phone">{customer.phoneResidential}</Detail>
            <Detail label="Office phone">{customer.phoneOffice}</Detail>
          </dl>
        </Section>

        <Section title="Identity (KYC)" description={canReveal ? "Numbers are masked. Showing a full number is recorded in the audit log." : "Numbers are masked. Your role cannot view full identity numbers."}>
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
            <MaskedId label="Aadhaar" masked={customer.aadhaarMasked} type="aadhaar" path={`/customers/${customer.id}/reveal`} canReveal={canReveal} />
            <MaskedId label="PAN" masked={customer.panMasked} type="pan" path={`/customers/${customer.id}/reveal`} canReveal={canReveal} />
            <MaskedId
              label={customer.otherKycType ? idTypeLabel(customer.otherKycType) : "Other ID"}
              masked={customer.otherKycMasked}
              type="otherKyc"
              path={`/customers/${customer.id}/reveal`}
              canReveal={canReveal}
            />
          </dl>
        </Section>

        <Section
          title="Guarantors"
          actions={
            canEdit && guarantors.length < 5 ? (
              <Button variant="secondary" className="h-8" onClick={() => setGForm({ record: null })}>
                <Plus className="h-4 w-4" /> Add guarantor
              </Button>
            ) : undefined
          }
        >
          {guarantors.length === 0 ? (
            <p className="text-[13px] text-ink-soft">No guarantors added.</p>
          ) : (
            <ul className="divide-y divide-line">
              {guarantors.map((g) => (
                <li key={g.id} className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
                  <dl className="grid flex-1 gap-x-6 gap-y-3 sm:grid-cols-3">
                    <Detail label="Name">{g.name}</Detail>
                    <Detail label="Relationship">{g.relationship}</Detail>
                    <Detail label="Occupation">{g.occupation}</Detail>
                    <Detail label="Mobile">{g.mobile}</Detail>
                    {g.idType ? (
                      <MaskedId label={idTypeLabel(g.idType)} masked={g.idMasked} type={g.idType} path={`/customers/${customer.id}/guarantors/${g.id}/reveal`} canReveal={canReveal} />
                    ) : (
                      <Detail label="Identity document">{null}</Detail>
                    )}
                    <Detail label="Address">{g.address}</Detail>
                  </dl>
                  {canEdit && (
                    <span className="inline-flex shrink-0 gap-1">
                      <Button variant="ghost" className="h-7 px-2" aria-label={`Edit ${g.name}`} title="Edit" onClick={() => setGForm({ record: g })}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" className="h-7 px-2 text-bad hover:bg-bad-bg" aria-label={`Remove ${g.name}`} title="Remove" onClick={() => setGDelete(g)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>

        {canSeeVehicles && vehicles !== null && (
          <Section
            title="Vehicles"
            actions={
              can("vehicles:create") ? (
                <Button variant="secondary" className="h-8" onClick={() => navigate(`/vehicles/new?customerId=${customer.id}`)}>
                  <Plus className="h-4 w-4" /> Add vehicle
                </Button>
              ) : undefined
            }
          >
            {vehicles.length === 0 ? (
              <p className="text-[13px] text-ink-soft">No vehicles are linked to this customer.</p>
            ) : (
              <ul className="divide-y divide-line">
                {vehicles.map((v) => (
                  <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                    <Link to={`/vehicles/${v.id}`} className="text-[13px] text-navy-700 hover:underline">
                      <span className="font-medium">
                        {v.manufacturer} {v.model}
                      </span>
                      <span className="ml-2 text-ink-soft">
                        {v.registrationNo ?? "Not registered"} · {categoryLabel(v.category)}
                      </span>
                    </Link>
                    <InsuranceBadge days={v.insuranceDays} />
                  </li>
                ))}
              </ul>
            )}
          </Section>
        )}

        <FinanceHistory customerId={customer.id} canStart={customer.status === "active"} />
        <DocumentsPanel entityType="customer" entityId={customer.id} canEdit={can("customers:edit")} />
      </div>

      {gForm && (
        <GuarantorForm
          customerId={customer.id}
          guarantor={gForm.record}
          onClose={() => setGForm(null)}
          onSaved={(m) => {
            setGForm(null);
            setNotice(m);
            void load();
          }}
        />
      )}

      {gDelete && (
        <Modal
          title="Remove guarantor?"
          width="sm"
          onClose={() => setGDelete(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setGDelete(null)}>
                Cancel
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void removeGuarantor()}>
                Remove
              </Button>
            </>
          }
        >
          <p className="text-[13px] text-ink-soft">
            <span className="font-medium text-ink">{gDelete.name}</span> will be removed from this customer. The change is recorded in the audit log.
          </p>
        </Modal>
      )}

      {cDelete && (
        <Modal
          title="Delete customer?"
          width="sm"
          onClose={() => setCDelete(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setCDelete(false)}>
                Cancel
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void removeCustomer()}>
                Delete
              </Button>
            </>
          }
        >
          <p className="text-[13px] text-ink-soft">
            This permanently removes <span className="font-medium text-ink">{customer.partyName}</span> and their guarantors. A customer who has finance accounts cannot be deleted; mark them inactive instead.
          </p>
        </Modal>
      )}
    </div>
  );
}
