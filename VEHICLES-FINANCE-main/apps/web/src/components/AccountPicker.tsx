import { useEffect, useId, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { formatPaise, type FinanceListRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";

export interface PickedAccount {
  id: string;
  accountNo: string;
  customerName: string;
  vehicleLabel: string;
}

interface Props {
  label: string;
  value: PickedAccount | null;
  onChange: (a: PickedAccount | null) => void;
  /** Extra query for the finance list, e.g. "recoverable=true" or "status=active". */
  filter: string;
  error?: string | undefined;
  hint?: string;
  required?: boolean;
  disabled?: boolean;
}

export function AccountPicker({ label, value, onChange, filter, error, hint, required, disabled }: Props) {
  const { branchId } = useAuth();
  const id = useId();
  const [text, setText] = useState("");
  const [results, setResults] = useState<FinanceListRow[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || !branchId) return;
    let cancelled = false;
    const t = setTimeout(() => {
      setLoading(true);
      const q = new URLSearchParams(filter);
      q.set("pageSize", "8");
      q.set("sort", "accountNo");
      q.set("dir", "asc");
      if (text.trim()) q.set("search", text.trim());
      api<{ rows: FinanceListRow[] }>(`/finance/accounts?${q}`)
        .then((r) => { if (!cancelled) { setResults(r.rows); setActive(0); setFailed(false); } })
        .catch(() => !cancelled && setFailed(true))
        .finally(() => !cancelled && setLoading(false));
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [text, open, branchId, filter]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const choose = (a: FinanceListRow) => {
    onChange({ id: a.id, accountNo: a.accountNo, customerName: a.customerName, vehicleLabel: `${a.vehicleLabel} · ${a.registrationNo ?? a.vehicleNo}` });
    setText("");
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, Math.max(results.length - 1, 0))); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter" && open && results[active]) { e.preventDefault(); choose(results[active]!); }
    else if (e.key === "Escape") setOpen(false);
  };

  return (
    <div className="space-y-1" ref={box}>
      <label htmlFor={id} className="block text-xs font-medium text-ink-soft">
        {label}
        {required && <span className="ml-0.5 text-bad">*</span>}
      </label>
      {value ? (
        <div className="flex h-9 items-center justify-between rounded border border-line bg-gray-50 px-3 text-sm">
          <span className="truncate">
            <span className="font-medium">{value.accountNo}</span> <span className="text-ink-faint">· {value.customerName} · {value.vehicleLabel}</span>
          </span>
          {!disabled && (
            <button type="button" onClick={() => onChange(null)} aria-label="Remove account" className="ml-2 rounded p-0.5 text-ink-faint hover:bg-gray-200">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      ) : (
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-ink-faint" aria-hidden />
          <input
            id={id}
            role="combobox"
            aria-expanded={open}
            aria-controls={`${id}-list`}
            aria-invalid={error ? true : undefined}
            autoComplete="off"
            disabled={disabled}
            placeholder="Search by account no, customer or vehicle"
            value={text}
            onChange={(e) => { setText(e.target.value); setOpen(true); }}
            onFocus={() => setOpen(true)}
            onKeyDown={onKeyDown}
            className={cn("h-9 w-full rounded border bg-white pl-8 pr-3 text-sm placeholder:text-ink-faint disabled:bg-gray-50", error ? "border-bad" : "border-line hover:border-gray-300")}
          />
          {open && (
            <ul id={`${id}-list`} role="listbox" className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded border border-line bg-white py-1 shadow-md">
              {loading && results.length === 0 && <li className="px-3 py-2 text-xs text-ink-faint">Searching…</li>}
              {failed && <li className="px-3 py-2 text-xs text-bad">Could not search accounts.</li>}
              {!loading && !failed && results.length === 0 && <li className="px-3 py-2 text-xs text-ink-faint">No matching accounts.</li>}
              {results.map((a, i) => (
                <li
                  key={a.id}
                  role="option"
                  aria-selected={i === active}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => { e.preventDefault(); choose(a); }}
                  className={cn("cursor-pointer px-3 py-2 text-[13px]", i === active && "bg-gray-100")}
                >
                  <span className="font-medium">{a.accountNo}</span>
                  <span className="ml-2 text-xs text-ink-faint">
                    {a.customerName} · {a.vehicleLabel} · outstanding {formatPaise(a.outstanding)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {error ? <p className="text-xs text-bad">{error}</p> : hint ? <p className="text-xs text-ink-faint">{hint}</p> : null}
    </div>
  );
}
