import { useEffect, useState } from "react";
import { useForm, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useNavigate, useParams } from "react-router-dom";
import { GENDERS, ID_TYPES, INDIAN_STATES, PARTY_TYPES, ageOn, customerCreateSchema, customerUpdateSchema, type CustomerDetail } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { PageHeader } from "@/components/PageHeader";
import { Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/FormControls";
import { ApiError, api } from "@/lib/api";
import { withBlank } from "./labels";

type Values = Record<string, string>;

const FIELDS = [
  "partyType", "partyName", "relationName", "dob", "gender", "occupation",
  "doorNo", "street", "villageTown", "mandal", "district", "state", "pinCode",
  "mobile", "phoneResidential", "phoneOffice", "aadhaar", "pan", "otherKycType", "otherKycNumber", "status",
] as const;

const stateOptions = [{ value: "", label: "Select state" }, ...INDIAN_STATES.map((s) => ({ value: s, label: s }))];
const statusOptions = [
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
];

function defaultsFrom(c: CustomerDetail | null): Values {
  const d: Values = Object.fromEntries(FIELDS.map((f) => [f, ""]));
  d.partyType = "individual";
  d.status = "active";
  if (!c) return d;
  // Identity numbers are never sent back to the browser, so those inputs start empty.
  const copy: Record<string, string | null> = {
    partyType: c.partyType, partyName: c.partyName, relationName: c.relationName, dob: c.dob, gender: c.gender, occupation: c.occupation,
    doorNo: c.doorNo, street: c.street, villageTown: c.villageTown, mandal: c.mandal, district: c.district, state: c.state, pinCode: c.pinCode,
    mobile: c.mobile, phoneResidential: c.phoneResidential, phoneOffice: c.phoneOffice, status: c.status,
  };
  for (const [k, v] of Object.entries(copy)) d[k] = v ?? "";
  return d;
}

export function CustomerFormPage() {
  const { id } = useParams();
  const { branchId } = useAuth();
  const [existing, setExisting] = useState<CustomerDetail | null>(null);
  const [loading, setLoading] = useState(Boolean(id));
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!id || !branchId) return;
    let cancelled = false;
    setLoading(true);
    api<{ customer: CustomerDetail }>(`/customers/${id}`)
      .then((r) => !cancelled && setExisting(r.customer))
      .catch((e) => !cancelled && setLoadError(e instanceof ApiError ? e.message : "Could not load the customer."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [id, branchId]);

  if (!branchId) return <PageHeader title="Customer" description="Select a branch in the top bar first." />;
  if (loadError) return <PageHeader title="Customer" description={loadError} />;
  if (id && (loading || !existing)) return <p className="text-ink-faint">Loading…</p>;
  return <CustomerForm key={id ?? "new"} existing={existing} />;
}

function CustomerForm({ existing }: { existing: CustomerDetail | null }) {
  const editing = existing !== null;
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(editing ? customerUpdateSchema : customerCreateSchema) as unknown as Resolver<Values>,
    defaultValues: defaultsFrom(existing),
  });

  const dob = watch("dob");
  const age = /^\d{4}-\d{2}-\d{2}$/.test(dob ?? "") && !Number.isNaN(new Date(`${dob}T00:00:00Z`).getTime()) ? ageOn(dob!) : null;
  const err = (k: string) => errors[k]?.message as string | undefined;

  const submit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      if (editing) {
        await api(`/customers/${existing.id}`, { method: "PUT", body: values });
        navigate(`/customers/${existing.id}`, { state: { notice: "Customer updated." } });
      } else {
        const r = await api<{ id: string }>("/customers", { body: values });
        navigate(`/customers/${r.id}`, { state: { notice: "Customer registered." } });
      }
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.fields) for (const [k, msg] of Object.entries(e.fields)) setError(k, { message: msg });
        // When the problem belongs to a field it is shown beside that field; the banner only points to it.
        setServerError(e.fields ? "Please correct the highlighted fields." : e.message);
      } else setServerError("Could not reach the server. Please try again.");
    }
  });

  const onFile = (label: string, masked: string | null) => (editing && masked ? `On file: ${masked}. Leave blank to keep it, or type a new number to replace it.` : undefined);

  return (
    <div className="max-w-4xl">
      <PageHeader
        title={editing ? `Edit ${existing.partyName}` : "New customer"}
        description={editing ? `Customer ${existing.customerNo}. Fields marked * are required.` : "Fields marked * are required. At least one identity document is needed."}
      />
      <form onSubmit={submit} noValidate className="space-y-5">
        {serverError && (
          <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">
            {serverError}
          </p>
        )}

        <Section title="Party details">
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label="Party type" required options={[...PARTY_TYPES]} error={err("partyType")} {...register("partyType")} />
            <Field label="Party name" required autoFocus error={err("partyName")} {...register("partyName")} />
            <Field label="Father / husband name" error={err("relationName")} {...register("relationName")} />
            <SelectField label="Gender" options={withBlank(GENDERS)} error={err("gender")} {...register("gender")} />
            <Field label="Date of birth" type="date" error={err("dob")} hint={age !== null ? `Age: ${age} years` : undefined} {...register("dob")} />
            <Field label="Occupation" error={err("occupation")} {...register("occupation")} />
          </div>
        </Section>

        <Section title="Address">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Door number" error={err("doorNo")} {...register("doorNo")} />
            <Field label="Street name" error={err("street")} {...register("street")} />
            <Field label="Village / town" required error={err("villageTown")} {...register("villageTown")} />
            <Field label="Mandal" error={err("mandal")} {...register("mandal")} />
            <Field label="District" required error={err("district")} {...register("district")} />
            <SelectField label="State" required options={stateOptions} error={err("state")} {...register("state")} />
            <Field label="PIN code" required inputMode="numeric" maxLength={6} error={err("pinCode")} {...register("pinCode")} />
          </div>
        </Section>

        <Section title="Contact">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Mobile number" required inputMode="tel" placeholder="10-digit number" error={err("mobile")} {...register("mobile")} />
            <Field label="Residential phone" inputMode="tel" hint="With STD code" error={err("phoneResidential")} {...register("phoneResidential")} />
            <Field label="Office phone" inputMode="tel" hint="With STD code" error={err("phoneOffice")} {...register("phoneOffice")} />
          </div>
        </Section>

        <Section title="Identity (KYC)" description="Stored encrypted. Shown masked after saving. Each number can belong to only one customer.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Aadhaar number"
              inputMode="numeric"
              autoComplete="off"
              placeholder="12 digits"
              error={err("aadhaar")}
              hint={onFile("Aadhaar", existing?.aadhaarMasked ?? null)}
              {...register("aadhaar")}
            />
            <Field
              label="PAN"
              autoComplete="off"
              placeholder="ABCDE1234F"
              maxLength={10}
              error={err("pan")}
              hint={onFile("PAN", existing?.panMasked ?? null)}
              {...register("pan")}
            />
            <SelectField label="Other approved ID" options={withBlank(ID_TYPES, "None")} error={err("otherKycType")} {...register("otherKycType")} />
            <Field
              label="Other ID number"
              autoComplete="off"
              error={err("otherKycNumber")}
              hint={onFile("ID", existing?.otherKycMasked ?? null)}
              {...register("otherKycNumber")}
            />
          </div>
        </Section>

        {editing && (
          <Section title="Status" description="Inactive customers stay on record but are hidden from new finance entries.">
            <div className="max-w-xs">
              <SelectField label="Status" required options={statusOptions} error={err("status")} {...register("status")} />
            </div>
          </Section>
        )}

        <div className="flex gap-2">
          <Button type="submit" loading={isSubmitting}>
            {editing ? "Save changes" : "Register customer"}
          </Button>
          <Button variant="secondary" onClick={() => navigate(editing ? `/customers/${existing.id}` : "/customers")}>
            Cancel
          </Button>
        </div>
      </form>
    </div>
  );
}
