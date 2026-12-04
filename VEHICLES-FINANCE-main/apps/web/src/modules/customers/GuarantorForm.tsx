import { useState } from "react";
import { useForm, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { GUARANTOR_ID_TYPES, guarantorSchema, type GuarantorDetail } from "@vfe/shared";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SelectField, TextareaField } from "@/components/ui/FormControls";
import { Modal } from "@/components/ui/Modal";
import { ApiError, api } from "@/lib/api";
import { withBlank } from "./labels";

type Values = Record<string, string>;

export function GuarantorForm({
  customerId,
  guarantor,
  onClose,
  onSaved,
}: {
  customerId: string;
  guarantor: GuarantorDetail | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const editing = guarantor !== null;
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(guarantorSchema) as unknown as Resolver<Values>,
    defaultValues: {
      name: guarantor?.name ?? "",
      relationship: guarantor?.relationship ?? "",
      occupation: guarantor?.occupation ?? "",
      address: guarantor?.address ?? "",
      mobile: guarantor?.mobile ?? "",
      idType: "",
      idNumber: "",
    },
  });
  const err = (k: string) => errors[k]?.message as string | undefined;
  const formId = "guarantor-form";

  const submit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      if (editing) await api(`/customers/${customerId}/guarantors/${guarantor.id}`, { method: "PUT", body: values });
      else await api(`/customers/${customerId}/guarantors`, { body: values });
      onSaved(editing ? "Guarantor updated." : "Guarantor added.");
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.fields) for (const [k, msg] of Object.entries(e.fields)) setError(k, { message: msg });
        setServerError(e.fields ? "Please correct the highlighted fields." : e.message);
      } else setServerError("Could not reach the server. Please try again.");
    }
  });

  return (
    <Modal
      title={editing ? "Edit guarantor" : "Add guarantor"}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={isSubmitting}>
            {editing ? "Save changes" : "Add guarantor"}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-4">
        {serverError && (
          <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">
            {serverError}
          </p>
        )}
        <Field label="Guarantor name" required error={err("name")} {...register("name")} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Relationship" placeholder="e.g. Brother" error={err("relationship")} {...register("relationship")} />
          <Field label="Occupation" error={err("occupation")} {...register("occupation")} />
        </div>
        <TextareaField label="Address" error={err("address")} {...register("address")} />
        <Field label="Mobile number" required inputMode="tel" error={err("mobile")} {...register("mobile")} />
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label="Identity document" options={withBlank(GUARANTOR_ID_TYPES, "None")} error={err("idType")} {...register("idType")} />
          <Field
            label="ID number"
            autoComplete="off"
            error={err("idNumber")}
            hint={editing && guarantor.idMasked ? `On file: ${guarantor.idMasked}. Leave both blank to keep it.` : undefined}
            {...register("idNumber")}
          />
        </div>
      </form>
    </Modal>
  );
}
