import { forwardRef, useId, type SelectHTMLAttributes, type TextareaHTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/cn";

const base = "w-full rounded border bg-white px-3 text-sm text-ink placeholder:text-ink-faint disabled:bg-gray-50 disabled:text-ink-soft";

function Wrap({ id, label, required, error, children }: { id: string; label: string; required?: boolean | undefined; error?: string | undefined; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-ink-soft">
        {label}
        {required && <span className="ml-0.5 text-bad">*</span>}
      </label>
      {children}
      {error && (
        <p id={`${id}-err`} className="text-xs text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  error?: string | undefined;
  options: { value: string; label: string }[];
}

export const SelectField = forwardRef<HTMLSelectElement, SelectProps>(function SelectField({ label, error, options, required, className, ...rest }, ref) {
  const id = useId();
  return (
    <Wrap id={id} label={label} required={required} error={error}>
      <select
        id={id}
        ref={ref}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-err` : undefined}
        className={cn(base, "h-9", error ? "border-bad" : "border-line", className)}
        {...rest}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Wrap>
  );
});

interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label: string;
  error?: string | undefined;
}

export const TextareaField = forwardRef<HTMLTextAreaElement, TextareaProps>(function TextareaField({ label, error, required, className, ...rest }, ref) {
  const id = useId();
  return (
    <Wrap id={id} label={label} required={required} error={error}>
      <textarea
        id={id}
        ref={ref}
        rows={3}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-err` : undefined}
        className={cn(base, "py-2", error ? "border-bad" : "border-line", className)}
        {...rest}
      />
    </Wrap>
  );
});
