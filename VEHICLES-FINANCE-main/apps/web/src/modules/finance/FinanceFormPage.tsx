import { useEffect, useState } from "react";
import { Controller, useForm, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  BANK_MODES,
  FREQUENCIES,
  INTEREST_METHODS,
  PAYMENT_MODES,
  financeTermsSchema,
  installmentDate,
  paiseToDecimal,
  rateMilliToDecimal,
  type CustomerDetail,
  type FinanceDetail,
  type FinanceOfficer,
  type Frequency,
  type VehicleDetail,
} from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { CustomerPicker, type PickedCustomer } from "@/components/CustomerPicker";
import { PageHeader } from "@/components/PageHeader";
import { Section } from "@/components/Section";
import { VehiclePicker, type PickedVehicle } from "@/components/VehiclePicker";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SelectField, TextareaField } from "@/components/ui/FormControls";
import { ApiError, api } from "@/lib/api";
import { SchedulePreview } from "./SchedulePreview";

type Values = Record<string, string | boolean>;

const FIELDS = [
  "customerId", "vehicleId", "financeDate", "initialPayment", "downPayment", "financeAmount", "docCharges", "rtoCharges", "hpCharges",
  "interestRate", "interestMethod", "frequency", "installments", "firstInstallmentDate", "paymentMode", "bankName", "ifsc", "bankAccountNo", "remarks", "financeOfficerId",
] as const;

const todayLocal = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

interface Preset {
  customer: PickedCustomer | null;
  vehicle: PickedVehicle | null;
}

function defaultsFrom(a: FinanceDetail | null, preset: Preset): Values {
  const d: Values = Object.fromEntries(FIELDS.map((f) => [f, ""]));
  const today = todayLocal();
  Object.assign(d, {
    financeDate: today, firstInstallmentDate: installmentDate(today, "monthly", 1), interestMethod: "flat", frequency: "monthly", paymentMode: "cash",
    chargesFinanced: false, customerId: preset.customer?.id ?? "", vehicleId: preset.vehicle?.id ?? "",
  });
  if (!a) return d;
  Object.assign(d, {
    customerId: a.customerId, vehicleId: a.vehicleId, financeDate: a.financeDate, initialPayment: paiseToDecimal(a.initialPayment), downPayment: paiseToDecimal(a.downPayment),
    financeAmount: paiseToDecimal(a.financeAmount), docCharges: paiseToDecimal(a.docCharges), rtoCharges: paiseToDecimal(a.rtoCharges), hpCharges: paiseToDecimal(a.hpCharges),
    chargesFinanced: a.chargesFinanced, interestRate: rateMilliToDecimal(a.interestRateMilli), interestMethod: a.interestMethod, frequency: a.frequency,
    installments: String(a.installmentCount), firstInstallmentDate: a.firstInstallmentDate, paymentMode: a.paymentMode, bankName: a.bankName ?? "", ifsc: a.bankIfsc ?? "",
    bankAccountNo: "", remarks: a.remarks ?? "", financeOfficerId: a.financeOfficerId ?? "",
  });
  return d;
}

export function FinanceFormPage() {
  const { id } = useParams();
  const [search] = useSearchParams();
  const presetCustomerId = id ? "" : (search.get("customerId") ?? "");
  const presetVehicleId = id ? "" : (search.get("vehicleId") ?? "");
  const { branchId } = useAuth();
  const [existing, setExisting] = useState<FinanceDetail | null>(null);
  const [preset, setPreset] = useState<Preset>({ customer: null, vehicle: null });
  const [loading, setLoading] = useState(Boolean(id || presetCustomerId || presetVehicleId));
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!branchId || (!id && !presetCustomerId && !presetVehicleId)) return;
    let cancelled = false;
    setLoading(true);
    const job = async () => {
      if (id) {
        const r = await api<{ account: FinanceDetail }>(`/finance/accounts/${id}`);
        if (!cancelled) setExisting(r.account);
        return;
      }
      let customerId = presetCustomerId;
      let vehicle: PickedVehicle | null = null;
      if (presetVehicleId) {
        const v = (await api<{ vehicle: VehicleDetail }>(`/vehicles/${presetVehicleId}`)).vehicle;
        vehicle = { id: v.id, vehicleNo: v.vehicleNo, label: `${v.manufacturer} ${v.model}`, registrationNo: v.registrationNo };
        if (v.customerId) customerId = v.customerId;
      }
      let customer: PickedCustomer | null = null;
      if (customerId) {
        const c = (await api<{ customer: CustomerDetail }>(`/customers/${customerId}`)).customer;
        customer = { id: c.id, customerNo: c.customerNo, partyName: c.partyName };
      }
      // A vehicle that belongs to nobody can still be preselected once a customer is chosen.
      if (!cancelled) setPreset({ customer, vehicle });
    };
    job()
      .catch((e) => !cancelled && (id || presetVehicleId) && setLoadError(e instanceof ApiError ? e.message : "Could not load."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [id, presetCustomerId, presetVehicleId, branchId]);

  if (!branchId) return <PageHeader title="Finance account" description="Select a branch in the top bar first." />;
  if (loadError) return <PageHeader title="Finance account" description={loadError} />;
  if (loading || (id && !existing)) return <p className="text-ink-faint">Loading…</p>;
  if (existing && existing.storedStatus !== "pending") return <Navigate to={`/finance/accounts/${existing.id}`} replace />;
  return <FinanceForm key={id ?? "new"} existing={existing} preset={preset} />;
}

function FinanceForm({ existing, preset }: { existing: FinanceDetail | null; preset: Preset }) {
  const editing = existing !== null;
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const [officers, setOfficers] = useState<FinanceOfficer[]>([]);
  const [methods, setMethods] = useState<{ value: string; label: string }[]>(INTEREST_METHODS.map((m) => ({ value: m.value, label: m.label })));
  const [customer, setCustomer] = useState<PickedCustomer | null>(
    existing ? { id: existing.customerId, customerNo: existing.customerNo, partyName: existing.customerName } : preset.customer,
  );
  const [vehicle, setVehicle] = useState<PickedVehicle | null>(
    existing ? { id: existing.vehicleId, vehicleNo: existing.vehicleNo, label: existing.vehicleLabel, registrationNo: existing.registrationNo } : preset.vehicle,
  );
  const {
    register, control, handleSubmit, setError, setValue, getValues, watch,
    formState: { errors, isSubmitting, dirtyFields },
  } = useForm<Values>({
    resolver: zodResolver(financeTermsSchema) as unknown as Resolver<Values>,
    defaultValues: defaultsFrom(existing, preset),
  });
  const err = (k: string) => errors[k]?.message as string | undefined;
  const values = watch();

  useEffect(() => {
    api<{ officers: FinanceOfficer[] }>("/finance/officers").then((r) => setOfficers(r.officers)).catch(() => setOfficers([]));
    api<{ methods: { code: string; name: string }[] }>("/finance/methods")
      .then((r) => r.methods.length > 0 && setMethods(r.methods.map((m) => ({ value: m.code, label: m.name }))))
      .catch(() => undefined);
  }, []);

  // Suggest the first installment one period after the finance date until the user chooses their own.
  const financeDate = String(values.financeDate ?? "");
  const frequency = String(values.frequency ?? "monthly") as Frequency;
  useEffect(() => {
    if (dirtyFields.firstInstallmentDate || editing) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(financeDate)) return;
    const d = new Date(`${financeDate}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return;
    setValue("firstInstallmentDate", installmentDate(financeDate, frequency, 1));
  }, [financeDate, frequency, dirtyFields.firstInstallmentDate, editing, setValue]);

  const mode = String(values.paymentMode ?? "cash");
  const bankNeeded = BANK_MODES.includes(mode);
  const methodHint = INTEREST_METHODS.find((m) => m.value === values.interestMethod)?.description;
  const officerOptions = [{ value: "", label: "Not assigned" }, ...officers.map((o) => ({ value: o.id, label: o.fullName }))];
  if (existing?.financeOfficerId && !officers.some((o) => o.id === existing.financeOfficerId)) officerOptions.push({ value: existing.financeOfficerId, label: existing.financeOfficerName ?? "Current officer" });

  const submit = handleSubmit(async () => {
    setServerError(null);
    // The schema turns amounts into paise for validation only. The API receives the text as typed and validates again.
    const body = getValues();
    try {
      if (editing) {
        await api(`/finance/accounts/${existing.id}`, { method: "PUT", body });
        navigate(`/finance/accounts/${existing.id}`, { state: { notice: "Finance account updated." } });
      } else {
        const r = await api<{ id: string }>("/finance/accounts", { body });
        navigate(`/finance/accounts/${r.id}`, { state: { notice: "Finance account created. Review the schedule, then activate it." } });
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
        title={editing ? `Edit ${existing.accountNo}` : "New finance account"}
        description="Fields marked * are required. The schedule below is calculated from these terms, and the server recalculates it when you save. The account stays Pending until you activate it; after that its amounts and schedule cannot be changed."
      />
      <form onSubmit={submit} noValidate className="space-y-5">
        {serverError && (
          <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">
            {serverError}
          </p>
        )}

        <Section title="Customer and vehicle" description="Only vehicles with no open finance account, and not owned by another customer, can be chosen.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Controller
              control={control}
              name="customerId"
              render={({ field }) => (
                <CustomerPicker
                  label="Customer"
                  required
                  value={customer}
                  error={err("customerId")}
                  onChange={(c) => {
                    setCustomer(c);
                    field.onChange(c?.id ?? "");
                    // A vehicle chosen for the previous customer may not be offered to the new one.
                    setVehicle(null);
                    setValue("vehicleId", "");
                  }}
                />
              )}
            />
            <Controller
              control={control}
              name="vehicleId"
              render={({ field }) => (
                <VehiclePicker
                  label="Vehicle"
                  required
                  value={vehicle}
                  customerId={customer?.id ?? ""}
                  error={err("vehicleId")}
                  onChange={(v) => {
                    setVehicle(v);
                    field.onChange(v?.id ?? "");
                  }}
                />
              )}
            />
          </div>
        </Section>

        <Section title="Finance details" description="Amounts are in rupees.">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Finance date" required type="date" error={err("financeDate")} {...register("financeDate")} />
            <Field label="Finance amount" required inputMode="decimal" placeholder="100000" error={err("financeAmount")} hint="Amount lent against the vehicle." {...register("financeAmount")} />
            <Field label="Down payment" inputMode="decimal" placeholder="0" error={err("downPayment")} {...register("downPayment")} />
            <Field label="Initial payment" inputMode="decimal" placeholder="0" error={err("initialPayment")} {...register("initialPayment")} />
            <Field label="Documentation charges" inputMode="decimal" placeholder="0" error={err("docCharges")} {...register("docCharges")} />
            <Field label="RTO charges" inputMode="decimal" placeholder="0" error={err("rtoCharges")} {...register("rtoCharges")} />
            <Field label="HP charges" inputMode="decimal" placeholder="0" error={err("hpCharges")} {...register("hpCharges")} />
          </div>
          <label className="mt-4 flex items-start gap-2 text-[13px]">
            <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-line" {...register("chargesFinanced")} />
            <span>
              Add the charges to the financed amount
              <span className="block text-xs text-ink-faint">Off: charges, initial payment and down payment are collected upfront and do not earn interest. On: charges are added to the amount interest is charged on.</span>
            </span>
          </label>
        </Section>

        <Section title="Interest and installments">
          <div className="grid gap-4 sm:grid-cols-3">
            <SelectField label="Interest method" required options={methods} error={err("interestMethod")} {...register("interestMethod")} />
            <Field label="Interest rate (% per year)" required inputMode="decimal" placeholder="12" error={err("interestRate")} {...register("interestRate")} />
            <SelectField label="Frequency" required options={FREQUENCIES.map((f) => ({ value: f.value, label: f.label }))} error={err("frequency")} {...register("frequency")} />
            <Field label="Number of installments" required type="number" min={1} max={360} inputMode="numeric" error={err("installments")} {...register("installments")} />
            <Field label="First installment date" required type="date" error={err("firstInstallmentDate")} {...register("firstInstallmentDate")} />
          </div>
          {methodHint && <p className="mt-3 text-xs text-ink-faint">{methodHint}</p>}
        </Section>

        <Section title="Schedule preview" description="Calculated here as you type, using the same rules as the server.">
          <SchedulePreview values={values} />
        </Section>

        <Section title="Payment and officer">
          <div className="grid gap-4 sm:grid-cols-3">
            <SelectField label="Payment mode" required options={[...PAYMENT_MODES]} error={err("paymentMode")} {...register("paymentMode")} />
            <Field label="Bank name" required={bankNeeded} error={err("bankName")} {...register("bankName")} />
            <Field label="IFSC" placeholder="HDFC0001234" autoComplete="off" error={err("ifsc")} {...register("ifsc")} />
            <Field
              label="Bank account number"
              autoComplete="off"
              inputMode="numeric"
              error={err("bankAccountNo")}
              hint={editing && existing.bankAccountMasked ? `On file: ${existing.bankAccountMasked}. Leave blank to keep it.` : "Stored encrypted; shown masked."}
              {...register("bankAccountNo")}
            />
            <SelectField label="Finance officer" options={officerOptions} error={err("financeOfficerId")} {...register("financeOfficerId")} />
          </div>
          <div className="mt-4">
            <TextareaField label="Remarks" error={err("remarks")} {...register("remarks")} />
          </div>
        </Section>

        <div className="flex gap-2">
          <Button type="submit" loading={isSubmitting}>
            {editing ? "Save changes" : "Create account"}
          </Button>
          <Button variant="secondary" onClick={() => navigate(editing ? `/finance/accounts/${existing.id}` : "/finance/accounts")}>
            Cancel
          </Button>
        </div>
      </form>
    </div>
  );
}
