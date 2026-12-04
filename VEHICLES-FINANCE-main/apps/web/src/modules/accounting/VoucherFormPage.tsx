import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Plus, Trash2 } from "lucide-react";
import { MANUAL_VOUCHER_TYPES, VOUCHER_TYPES, formatPaise, parsePaise, voucherTypeLabel } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { PageHeader } from "@/components/PageHeader";
import { Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SelectField, TextareaField } from "@/components/ui/FormControls";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { todayIST } from "./labels";

interface Acct { id: string; code: string; name: string; nature: string; kind: string; isSystem: boolean }
interface Line { accountId: string; amount: string; debit: string; credit: string }
const blankLine = (): Line => ({ accountId: "", amount: "", debit: "", credit: "" });
const paise = (s: string): number => { try { return s.trim() ? (parsePaise(s) ?? 0) : 0; } catch { return 0; } };

const HEADER_LABEL: Record<string, string> = { payment: "Paid from (cash or bank account)", receipt: "Received into (cash or bank account)", contra: "From account" };
const LINE_LABEL: Record<string, string> = { payment: "Paid to", receipt: "Received from" };

export function VoucherFormPage() {
  const { branchId } = useAuth();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const typeParam = search.get("type") ?? "payment";
  const type = (MANUAL_VOUCHER_TYPES as readonly string[]).includes(typeParam) ? typeParam : "payment";
  const [accts, setAccts] = useState<Acct[]>([]);
  const [date, setDate] = useState(todayIST());
  const [header, setHeader] = useState("");
  const [toAccount, setToAccount] = useState("");
  const [amount, setAmount] = useState("");
  const [lines, setLines] = useState<Line[]>([blankLine(), blankLine()]);
  const [narration, setNarration] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per form: a double click or a retry can never post the same voucher twice.
  const key = useRef(crypto.randomUUID());

  useEffect(() => { api<{ accounts: Acct[] }>("/accounting/accounts/options").then((r) => setAccts(r.accounts)).catch(() => setAccts([])); }, []);
  // Changing the voucher type starts that voucher afresh.
  useEffect(() => { setHeader(""); setToAccount(""); setAmount(""); setLines(type === "journal" ? [blankLine(), blankLine()] : [blankLine()]); setErrors({}); setFormError(null); }, [type]);

  const cashBank = useMemo(() => accts.filter((a) => a.kind !== "general"), [accts]);
  const general = useMemo(() => accts.filter((a) => a.kind === "general" && !a.isSystem), [accts]);
  const forJournal = useMemo(() => accts.filter((a) => !a.isSystem || a.kind !== "general"), [accts]);
  const opts = (list: Acct[], blank: string) => [{ value: "", label: blank }, ...list.map((a) => ({ value: a.id, label: `${a.code} — ${a.name}` }))];

  const setLine = (i: number, k: keyof Line, v: string) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const total = lines.reduce((s, l) => s + paise(l.amount), 0);
  const dr = lines.reduce((s, l) => s + paise(l.debit), 0);
  const cr = lines.reduce((s, l) => s + paise(l.credit), 0);
  const balanced = type !== "journal" || (dr === cr && dr > 0);

  if (!branchId) return <PageHeader title="New voucher" description="Select a branch in the top bar first." />;

  const submit = async () => {
    setBusy(true); setErrors({}); setFormError(null);
    const body = type === "contra"
      ? { type, voucherDate: date, accountId: header, toAccountId: toAccount, amount, narration, idempotencyKey: key.current }
      : type === "journal"
        ? { type, voucherDate: date, lines: lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit })), narration, idempotencyKey: key.current }
        : { type, voucherDate: date, accountId: header, lines: lines.map((l) => ({ accountId: l.accountId, amount: l.amount })), narration, idempotencyKey: key.current };
    try {
      const r = await api<{ id: string; voucherNo: string }>("/accounting/vouchers", { body });
      navigate(`/transactions/vouchers/${r.id}`, { state: { notice: `${r.voucherNo} recorded.` } });
    } catch (e) {
      if (e instanceof ApiError) { if (e.fields) setErrors(e.fields); setFormError(e.fields ? "Please correct the highlighted fields." : e.message); }
      else setFormError("Could not reach the server. Please try again.");
      setBusy(false);
    }
  };

  const typeOptions = VOUCHER_TYPES.filter((t) => (MANUAL_VOUCHER_TYPES as readonly string[]).includes(t.value)).map((t) => ({ value: t.value, label: t.label }));
  return (
    <div className="max-w-4xl">
      <PageHeader title={`New ${voucherTypeLabel(type)}`} description="Every voucher is stored as balanced debit and credit entries. It cannot be edited or deleted afterwards; a wrong one is reversed with a reason." />
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate className="space-y-5">
        {formError && <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{formError}</p>}
        <Section title="Voucher">
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label="Voucher type" options={typeOptions} value={type} onChange={(e) => setSearch({ type: e.target.value }, { replace: true })} />
            <Field label="Date" required type="date" max={todayIST()} value={date} onChange={(e) => setDate(e.target.value)} error={errors.voucherDate} />
            {type !== "journal" && <SelectField label={HEADER_LABEL[type]!} required options={opts(cashBank, "Choose an account")} value={header} onChange={(e) => setHeader(e.target.value)} error={errors.accountId} />}
            {type === "contra" && <SelectField label="To account (cash or bank)" required options={opts(cashBank, "Choose an account")} value={toAccount} onChange={(e) => setToAccount(e.target.value)} error={errors.toAccountId} />}
            {type === "contra" && <Field label="Amount (₹)" required inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} error={errors.amount} hint={paise(amount) ? formatPaise(paise(amount)) : undefined} />}
          </div>
        </Section>

        {type !== "contra" && (
          <Section title={type === "journal" ? "Entries" : "Accounts"} description={type === "journal" ? "Debits and credits must be equal. Each line is either a debit or a credit." : type === "payment" ? "The accounts the money was spent on." : "The accounts the money came from (income, capital and so on)."}>
            {errors.lines && <p role="alert" className="mb-3 text-xs text-bad">{errors.lines}</p>}
            <div className="space-y-3">
              {lines.map((l, i) => (
                <div key={i} className="grid items-start gap-3 sm:grid-cols-[1fr_9rem_9rem_2rem]">
                  <SelectField label={type === "journal" ? `Account ${i + 1}` : `${LINE_LABEL[type]} ${i + 1}`} options={opts(type === "journal" ? forJournal : general, "Choose an account")} value={l.accountId} onChange={(e) => setLine(i, "accountId", e.target.value)} error={errors[`lines.${i}.accountId`]} />
                  {type === "journal" ? (
                    <>
                      <Field label="Debit (₹)" inputMode="decimal" value={l.debit} onChange={(e) => setLine(i, "debit", e.target.value)} error={errors[`lines.${i}.debit`]} />
                      <Field label="Credit (₹)" inputMode="decimal" value={l.credit} onChange={(e) => setLine(i, "credit", e.target.value)} error={errors[`lines.${i}.credit`]} />
                    </>
                  ) : (
                    <div className="sm:col-span-2"><Field label="Amount (₹)" inputMode="decimal" placeholder="0.00" value={l.amount} onChange={(e) => setLine(i, "amount", e.target.value)} error={errors[`lines.${i}.amount`]} /></div>
                  )}
                  <Button variant="ghost" className="mt-5 h-8 px-1.5" aria-label={`Remove line ${i + 1}`} disabled={lines.length <= (type === "journal" ? 2 : 1)} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <Button variant="secondary" className="h-8" disabled={lines.length >= 50} onClick={() => setLines((ls) => [...ls, blankLine()])}><Plus className="h-4 w-4" /> Add line</Button>
              {type === "journal" ? (
                <p className={cn("text-xs tabular-nums", balanced ? "text-ok" : "text-bad")} aria-live="polite">Debit {formatPaise(dr)} · Credit {formatPaise(cr)}{dr !== cr ? ` · Difference ${formatPaise(Math.abs(dr - cr))}` : dr > 0 ? " · Balanced" : ""}</p>
              ) : <p className="text-xs tabular-nums text-ink-soft">Total {formatPaise(total)}</p>}
            </div>
          </Section>
        )}

        <Section title="Narration"><TextareaField label="Narration" value={narration} onChange={(e) => setNarration(e.target.value)} error={errors.narration} maxLength={300} /></Section>
        <div className="flex gap-2">
          <Button type="submit" loading={busy} disabled={!balanced}>Record voucher</Button>
          <Button variant="secondary" onClick={() => navigate("/transactions/vouchers")}>Cancel</Button>
        </div>
      </form>
    </div>
  );
}
