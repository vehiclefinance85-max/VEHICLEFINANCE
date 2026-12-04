import { useMemo, useState } from "react";
import { useForm, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { buildResourceSchema, type FieldSpec, type ResourceSpec } from "@vfe/shared";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SelectField, TextareaField } from "@/components/ui/FormControls";
import { Modal } from "@/components/ui/Modal";
import { ApiError, api } from "@/lib/api";

type Values = Record<string, unknown>;

const toFormValue = (f: FieldSpec, v: unknown): string => (v === null || v === undefined ? (f.defaultValue ?? "") : String(v));

export function RecordForm({
  spec,
  record,
  onClose,
  onSaved,
}: {
  spec: ResourceSpec;
  record: Values | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const schema = useMemo(() => buildResourceSchema(spec), [spec]);
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(schema as unknown as Parameters<typeof zodResolver>[0]) as unknown as Resolver<Values>,
    defaultValues: Object.fromEntries(spec.fields.map((f) => [f.key, toFormValue(f, record?.[f.key])])),
  });

  const editing = record !== null;
  const formId = `form-${spec.slug}`;

  const submit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      if (editing) await api(`/master/${spec.slug}/${String(record.id)}`, { method: "PUT", body: values });
      else await api(`/master/${spec.slug}`, { method: "POST", body: values });
      onSaved(`${spec.label} ${editing ? "updated" : "created"}.`);
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.fields) for (const [k, msg] of Object.entries(e.fields)) setError(k, { message: msg });
        setServerError(e.fields ? "Please correct the highlighted fields." : e.message);
      } else setServerError("Could not reach the server. Please try again.");
    }
  });

  return (
    <Modal
      title={editing ? `Edit ${spec.label.toLowerCase()}` : `New ${spec.label.toLowerCase()}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={isSubmitting}>
            {editing ? "Save changes" : "Create"}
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
        {spec.fields.map((f) => {
          const error = errors[f.key]?.message as string | undefined;
          if (f.type === "select")
            return <SelectField key={f.key} label={f.label} required={f.required} options={f.options ?? []} error={error} {...register(f.key)} />;
          if (f.type === "textarea")
            return <TextareaField key={f.key} label={f.label} required={f.required} maxLength={f.maxLength} error={error} {...register(f.key)} />;
          return (
            <Field
              key={f.key}
              label={f.label}
              required={f.required}
              type={f.type === "number" ? "number" : f.type === "email" ? "email" : "text"}
              inputMode={f.type === "number" ? "numeric" : undefined}
              min={f.min}
              maxLength={f.maxLength}
              placeholder={f.placeholder}
              error={error}
              {...register(f.key)}
            />
          );
        })}
      </form>
    </Modal>
  );
}
