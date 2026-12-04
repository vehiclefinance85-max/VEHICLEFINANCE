import { useEffect, useState } from "react";
import { Controller, useForm, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { VEHICLE_CATEGORIES, VEHICLE_CONDITIONS, VEHICLE_TYPES, vehicleSchema, type CustomerDetail, type ListResponse, type VehicleDetail } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { CustomerPicker, type PickedCustomer } from "@/components/CustomerPicker";
import { PageHeader } from "@/components/PageHeader";
import { Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/FormControls";
import { ApiError, api } from "@/lib/api";
import { insuranceText, wheelsFor } from "./labels";

type Values = Record<string, string>;

const categoryOptions = [{ value: "", label: "Select category" }, ...VEHICLE_CATEGORIES.map((c) => ({ value: c.value, label: c.label }))];
const statusOptions = [
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
];

const FIELDS = ["category", "manufacturer", "model", "wheels", "vehicleType", "condition", "registrationNo", "engineNo", "chassisNo", "insuranceDueDate", "customerId", "dealerId", "status"] as const;

function defaultsFrom(v: VehicleDetail | null, customerId: string): Values {
  const d: Values = Object.fromEntries(FIELDS.map((f) => [f, ""]));
  d.vehicleType = "non_transport";
  d.condition = "used";
  d.status = "active";
  d.customerId = customerId;
  if (!v) return d;
  Object.assign(d, {
    category: v.category, manufacturer: v.manufacturer, model: v.model, wheels: String(v.wheels), vehicleType: v.vehicleType, condition: v.condition,
    registrationNo: v.registrationNo ?? "", engineNo: v.engineNo, chassisNo: v.chassisNo, insuranceDueDate: v.insuranceDueDate ?? "",
    customerId: v.customerId ?? "", dealerId: v.dealerId ?? "", status: v.status,
  });
  return d;
}

/** Whole days from the browser's today to the entered date, for the live hint beside the field. */
function daysFromToday(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const target = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today) / 86_400_000);
}

export function VehicleFormPage() {
  const { id } = useParams();
  const [search] = useSearchParams();
  const presetCustomer = id ? "" : (search.get("customerId") ?? "");
  const { branchId } = useAuth();
  const [existing, setExisting] = useState<VehicleDetail | null>(null);
  const [preset, setPreset] = useState<PickedCustomer | null>(null);
  const [loading, setLoading] = useState(Boolean(id || presetCustomer));
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!branchId || (!id && !presetCustomer)) return;
    let cancelled = false;
    setLoading(true);
    const job = id
      ? api<{ vehicle: VehicleDetail }>(`/vehicles/${id}`).then((r) => !cancelled && setExisting(r.vehicle))
      : api<{ customer: CustomerDetail }>(`/customers/${presetCustomer}`).then(
          (r) => !cancelled && setPreset({ id: r.customer.id, customerNo: r.customer.customerNo, partyName: r.customer.partyName }),
        );
    job
      .catch((e) => !cancelled && (id ? setLoadError(e instanceof ApiError ? e.message : "Could not load the vehicle.") : undefined))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [id, presetCustomer, branchId]);

  if (!branchId) return <PageHeader title="Vehicle" description="Select a branch in the top bar first." />;
  if (loadError) return <PageHeader title="Vehicle" description={loadError} />;
  if (loading || (id && !existing)) return <p className="text-ink-faint">Loading…</p>;
  return <VehicleForm key={id ?? "new"} existing={existing} presetCustomer={preset} />;
}

function VehicleForm({ existing, presetCustomer }: { existing: VehicleDetail | null; presetCustomer: PickedCustomer | null }) {
  const editing = existing !== null;
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const [dealers, setDealers] = useState<{ value: string; label: string }[]>([]);
  const [customer, setCustomer] = useState<PickedCustomer | null>(
    existing?.customerId ? { id: existing.customerId, customerNo: existing.customerNo ?? "", partyName: existing.customerName ?? "" } : presetCustomer,
  );
  const {
    register,
    control,
    handleSubmit,
    setError,
    setValue,
    watch,
    formState: { errors, isSubmitting, dirtyFields },
  } = useForm<Values>({
    resolver: zodResolver(vehicleSchema) as unknown as Resolver<Values>,
    defaultValues: defaultsFrom(existing, presetCustomer?.id ?? ""),
  });
  const err = (k: string) => errors[k]?.message as string | undefined;

  useEffect(() => {
    api<ListResponse>("/master/dealers?status=active&pageSize=100&sort=name&dir=asc")
      .then((r) => setDealers(r.rows.map((d) => ({ value: String(d.id), label: `${String(d.name)} (${String(d.code)})` }))))
      .catch(() => setDealers([]));
  }, []);

  const dealerOptions = [{ value: "", label: "No dealer" }, ...dealers];
  // Keep the saved dealer selectable even if it has since been made inactive.
  if (existing?.dealerId && !dealers.some((d) => d.value === existing.dealerId)) dealerOptions.push({ value: existing.dealerId, label: existing.dealerName ?? "Current dealer" });

  const categoryReg = register("category");
  const due = daysFromToday(watch("insuranceDueDate") ?? "");

  const submit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      if (editing) {
        await api(`/vehicles/${existing.id}`, { method: "PUT", body: values });
        navigate(`/vehicles/${existing.id}`, { state: { notice: "Vehicle updated." } });
      } else {
        const r = await api<{ id: string }>("/vehicles", { body: values });
        navigate(`/vehicles/${r.id}`, { state: { notice: "Vehicle registered." } });
      }
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.fields) for (const [k, msg] of Object.entries(e.fields)) setError(k, { message: msg });
        setServerError(e.fields ? "Please correct the highlighted fields." : e.message);
      } else setServerError("Could not reach the server. Please try again.");
    }
  });

  return (
    <div className="max-w-4xl">
      <PageHeader
        title={editing ? `Edit ${existing.vehicleNo}` : "New vehicle"}
        description={editing ? "Fields marked * are required." : "Fields marked * are required. Registration can be left blank for a new vehicle that is not yet registered."}
      />
      <form onSubmit={submit} noValidate className="space-y-5">
        {serverError && (
          <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">
            {serverError}
          </p>
        )}

        <Section title="Vehicle details">
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              label="Category"
              required
              options={categoryOptions}
              error={err("category")}
              {...categoryReg}
              onChange={(e) => {
                void categoryReg.onChange(e);
                // Suggest the usual wheel count, unless the user has already typed their own.
                const w = wheelsFor(e.target.value);
                if (!editing && w && !dirtyFields.wheels) setValue("wheels", String(w));
              }}
            />
            <Field label="Number of wheels" required type="number" min={2} max={18} inputMode="numeric" error={err("wheels")} {...register("wheels")} />
            <Field label="Manufacturer" required placeholder="e.g. Maruti Suzuki" error={err("manufacturer")} {...register("manufacturer")} />
            <Field label="Vehicle model" required placeholder="e.g. Swift VXi" error={err("model")} {...register("model")} />
            <SelectField label="Vehicle type" required options={[...VEHICLE_TYPES]} error={err("vehicleType")} {...register("vehicleType")} />
            <SelectField label="Condition" required options={[...VEHICLE_CONDITIONS]} error={err("condition")} {...register("condition")} />
          </div>
        </Section>

        <Section title="Identification" description="Each number can belong to only one vehicle.">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Registration number" placeholder="AP39AB1234" autoComplete="off" error={err("registrationNo")} {...register("registrationNo")} />
            <Field label="Engine number" required autoComplete="off" error={err("engineNo")} {...register("engineNo")} />
            <Field label="Chassis number" required autoComplete="off" error={err("chassisNo")} {...register("chassisNo")} />
          </div>
        </Section>

        <Section title="Insurance">
          <div className="max-w-xs">
            <Field label="Insurance due date" type="date" error={err("insuranceDueDate")} hint={due !== null ? insuranceText(due) : "Leave blank if not known yet."} {...register("insuranceDueDate")} />
          </div>
        </Section>

        <Section title="Customer and dealer">
          <div className="grid gap-4 sm:grid-cols-2">
            <Controller
              control={control}
              name="customerId"
              render={({ field }) => (
                <CustomerPicker
                  label="Customer"
                  value={customer}
                  error={err("customerId")}
                  hint="Optional. Link the vehicle to the customer who owns or is financing it."
                  onChange={(c) => {
                    setCustomer(c);
                    field.onChange(c?.id ?? "");
                  }}
                />
              )}
            />
            <SelectField label="Dealer" options={dealerOptions} error={err("dealerId")} {...register("dealerId")} />
          </div>
        </Section>

        {editing && (
          <Section title="Status" description="Inactive vehicles stay on record but are left out of insurance reminders.">
            <div className="max-w-xs">
              <SelectField label="Status" required options={statusOptions} error={err("status")} {...register("status")} />
            </div>
          </Section>
        )}

        <div className="flex gap-2">
          <Button type="submit" loading={isSubmitting}>
            {editing ? "Save changes" : "Register vehicle"}
          </Button>
          <Button variant="secondary" onClick={() => navigate(editing ? `/vehicles/${existing.id}` : "/vehicles")}>
            Cancel
          </Button>
        </div>
      </form>
    </div>
  );
}
