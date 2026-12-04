import { useCallback, useEffect, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { formatPaise, parsePaise, type OpeningBalance, type YearEnd, type YearEndRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { PageHeader } from "@/components/PageHeader";
import { Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/FormControls";
import { Modal } from "@/components/ui/Modal";
import { ApiError, api } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";
import { optionLabel, todayIST, useAccountOptions } from "./labels";
import { Err, NeedBranch, th, td } from "./Reports";

const paise = (s: string): number => { try { return s.trim() ? (parsePaise(s) ?? 0) : 0; } catch { return 0; } };
const money = (p: number): string => (p < 0 ? `(${formatPaise(-p)})` : formatPaise(p));
const msg = (e: unknown, fallback: string): string => (e instanceof ApiError ? e.message : fallback);

/* ---------------------------------- opening balances ---------------------------------- */

interface Line { accountId: string; debit: string; credit: string }
const blank = (): Line => ({ accountId: "", debit: "", credit: "" });

export function OpeningBalancesPage() {
  const { branchId, can } = useAuth();
  const { options } = useAccountOptions();
  const [data, setData] = useState<OpeningBalance | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reversing, setReversing] = useState(false);
  const load = useCallback(async () => {
    try { setData(await api<OpeningBalance>("/accounting/opening-balance")); setError(null); } catch (e) { setError(msg(e, "Could not load.")); }
  }, []);
  useEffect(() => { if (branchId) void load(); }, [branchId, load]);

  return (
    <div>
      <PageHeader title="Opening Balances" description="The balances this branch's books start with, entered once at the start of a financial year. Profit or loss of earlier years belongs in Retained Earnings." />
      <NeedBranch>
        <Err msg={error} />
        {data?.voucher ? (
          <Section
            title={`Entered ${formatDate(data.voucher.date)} · ${data.voucher.voucherNo}`}
            description={`Entered by ${data.voucher.createdByName ?? "unknown"}. To correct a figure, reverse these balances with a reason and enter them again.`}
            actions={can("accounting:edit") && <Button variant="secondary" className="h-8" onClick={() => setReversing(true)}>Reverse</Button>}
          >
            <div className="overflow-x-auto" data-testid="opening-saved">
              <table className="w-full text-[13px]">
                <thead className="text-xs text-ink-soft"><tr><th scope="col" className={`${th} text-left`}>Account</th><th scope="col" className={`${th} text-right`}>Debit</th><th scope="col" className={`${th} text-right`}>Credit</th></tr></thead>
                <tbody>
                  {data.voucher.lines.map((l) => (
                    <tr key={l.accountId} className="border-t border-line"><td className={td}>{l.name} <span className="text-xs text-ink-faint">{l.code}</span></td><td className={`${td} text-right tabular-nums`}>{l.debit ? formatPaise(l.debit) : ""}</td><td className={`${td} text-right tabular-nums`}>{l.credit ? formatPaise(l.credit) : ""}</td></tr>
                  ))}
                </tbody>
                <tfoot className="border-t border-line bg-gray-50 font-medium"><tr><td className={td}>Total</td><td className={`${td} text-right tabular-nums`}>{formatPaise(data.voucher.total)}</td><td className={`${td} text-right tabular-nums`}>{formatPaise(data.voucher.total)}</td></tr></tfoot>
              </table>
            </div>
          </Section>
        ) : data ? (
          can("accounting:create") ? <OpeningForm accounts={options.filter((a) => ["asset", "liability", "capital"].includes(a.nature))} onDone={load} />
            : <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">No opening balances have been entered for this branch.</p>
        ) : null}
      </NeedBranch>
      {reversing && <ReasonModal title="Reverse opening balances" button="Reverse" note="The opening balances stay on record, marked reversed. You can then enter them again." onClose={() => setReversing(false)}
        onSubmit={async (reason) => { await api("/accounting/opening-balance/reverse", { body: { reason } }); setReversing(false); await load(); }} />}
    </div>
  );
}

function OpeningForm({ accounts, onDone }: { accounts: { id: string; code: string; name: string; nature: string }[]; onDone: () => Promise<void> }) {
  const thisYear = Number(todayIST().slice(5, 7)) >= 4 ? Number(todayIST().slice(0, 4)) : Number(todayIST().slice(0, 4)) - 1;
  const [year, setYear] = useState(String(thisYear));
  const [lines, setLines] = useState<Line[]>([blank(), blank()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(crypto.randomUUID());
  const setLine = (i: number, k: keyof Line, v: string) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const dr = lines.reduce((s, l) => s + paise(l.debit), 0), cr = lines.reduce((s, l) => s + paise(l.credit), 0);
  const years = Array.from({ length: 6 }, (_, i) => thisYear - i);
  const opts = [{ value: "", label: "Choose an account" }, ...accounts.map((a) => ({ value: a.id, label: optionLabel(a) }))];

  const save = async () => {
    setBusy(true); setErrors({}); setFormError(null);
    try {
      await api("/accounting/opening-balance", { body: { date: `${year}-04-01`, idempotencyKey: key.current, lines: lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit })) } });
      await onDone();
    } catch (e) {
      key.current = crypto.randomUUID();
      if (e instanceof ApiError) { setFormError(e.message); if (e.fields) setErrors(e.fields); } else setFormError("Could not save the opening balances.");
    } finally { setBusy(false); }
  };

  return (
    <Section title="Enter opening balances" description="Assets, liabilities and capital only. Debits must equal credits. An asset normally has a debit balance; a liability or capital account a credit balance.">
      <div className="space-y-3" data-testid="opening-form">
        {formError && <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{formError}</p>}
        <div className="max-w-xs"><SelectField label="Books start on" options={years.map((y) => ({ value: String(y), label: `1 April ${y}` }))} value={year} onChange={(e) => setYear(e.target.value)} error={errors.date} /></div>
        <div className="space-y-2">
          {lines.map((l, i) => (
            <div key={i} className="grid grid-cols-[1fr_8rem_8rem_2rem] items-start gap-2">
              <SelectField label={i === 0 ? "Account" : ""} aria-label={`Account ${i + 1}`} options={opts} value={l.accountId} onChange={(e) => setLine(i, "accountId", e.target.value)} error={errors[`lines.${i}.accountId`]} />
              <Field label={i === 0 ? "Debit" : ""} aria-label={`Debit ${i + 1}`} inputMode="decimal" value={l.debit} onChange={(e) => setLine(i, "debit", e.target.value)} error={errors[`lines.${i}.debit`]} />
              <Field label={i === 0 ? "Credit" : ""} aria-label={`Credit ${i + 1}`} inputMode="decimal" value={l.credit} onChange={(e) => setLine(i, "credit", e.target.value)} />
              <Button variant="ghost" className={`h-8 px-1 ${i === 0 ? "mt-[1.4rem]" : ""}`} aria-label={`Remove line ${i + 1}`} disabled={lines.length <= 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
            </div>
          ))}
        </div>
        {errors.lines && <p className="text-xs text-bad">{errors.lines}</p>}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button variant="secondary" className="h-8" onClick={() => setLines((ls) => [...ls, blank()])}><Plus className="h-4 w-4" /> Add line</Button>
          <p className="text-xs text-ink-soft" data-testid="opening-totals">Debits {formatPaise(dr)} · Credits {formatPaise(cr)} · {dr === cr ? (dr > 0 ? "Agree" : "Nothing entered") : `Difference ${formatPaise(Math.abs(dr - cr))}`}</p>
        </div>
        <div className="flex justify-end"><Button loading={busy} disabled={dr !== cr || dr === 0} onClick={() => void save()}>Save opening balances</Button></div>
      </div>
    </Section>
  );
}

/* ---------------------------------- year-end closing ---------------------------------- */

function ReasonModal({ title, button, note, onClose, onSubmit }: { title: string; button: string; note: string; onClose: () => void; onSubmit: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (reason.trim().length < 3) { setError("Give a reason (at least 3 characters)"); return; }
    setBusy(true);
    try { await onSubmit(reason.trim()); } catch (e) { setError(msg(e, "Could not complete this.")); setBusy(false); }
  };
  return (
    <Modal title={title} width="sm" onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={() => void go()}>{button}</Button></>}>
      <div className="space-y-3"><p className="text-[13px] text-ink-soft">{note}</p><Field label="Reason" required value={reason} onChange={(e) => setReason(e.target.value)} error={error ?? undefined} maxLength={300} /></div>
    </Modal>
  );
}

const STATUS_STYLE: Record<YearEndRow["status"], string> = { closed: "bg-ok-bg text-ok", ready: "bg-blue-50 text-navy-700", running: "bg-gray-100 text-ink-soft", blocked: "bg-gray-100 text-ink-soft" };
const STATUS_TEXT: Record<YearEndRow["status"], string> = { closed: "Closed", ready: "Ready to close", running: "In progress", blocked: "Waiting" };

export function YearEndPage() {
  const { branchId, can } = useAuth();
  const [data, setData] = useState<YearEnd | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState<YearEndRow | null>(null);
  const [reopening, setReopening] = useState<YearEndRow | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setData(await api<YearEnd>("/accounting/year-end")); setError(null); } catch (e) { setError(msg(e, "Could not load.")); }
  }, []);
  useEffect(() => { if (branchId) void load(); }, [branchId, load]);

  const close = async () => {
    if (!closing) return;
    setBusy(true);
    try { await api("/accounting/year-end/close", { body: { fyStart: closing.fyStart } }); setClosing(null); await load(); }
    catch (e) { setError(msg(e, "Could not close the year.")); setClosing(null); }
    finally { setBusy(false); }
  };

  return (
    <div>
      <PageHeader title="Year-end Closing" description="Closing a financial year moves its profit or loss into Retained Earnings, so income and expense accounts start the next year at nil, and locks the year: nothing dated inside it can be posted or reversed until an administrator reopens it." />
      <NeedBranch>
        <Err msg={error} />
        {data && (
          <div className="overflow-x-auto rounded border border-line bg-white" data-testid="year-end">
            <table className="w-full text-[13px]">
              <thead className="bg-gray-50 text-xs text-ink-soft"><tr><th scope="col" className={`${th} text-left`}>Financial year</th><th scope="col" className={`${th} text-left`}>Status</th><th scope="col" className={`${th} text-right`}>Profit / (loss)</th><th scope="col" className={`${th} text-left`}>Closing entry</th><th scope="col" className={`${th} text-right`}><span className="sr-only">Action</span></th></tr></thead>
              <tbody>
                {data.years.map((y) => (
                  <tr key={y.fyStart} className="border-t border-line" data-testid={`fy-${y.fyStart}`}>
                    <td className={td}><span className="font-medium">{y.label}</span> <span className="text-xs text-ink-faint">{formatDate(y.from)} to {formatDate(y.to)}</span></td>
                    <td className={td}><span className={`inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[y.status]}`}>{STATUS_TEXT[y.status]}</span>{y.reason && <span className="ml-2 text-xs text-ink-soft">{y.reason}</span>}</td>
                    <td className={`${td} text-right tabular-nums`}>{money(y.netProfit)}</td>
                    <td className={td}>{y.closure ? <span className="text-xs text-ink-soft">{y.closure.voucherNo ?? "Nothing to transfer"} · {formatDate(y.closure.closedAt.slice(0, 10))}{y.closure.closedByName ? ` · ${y.closure.closedByName}` : ""}</span> : "—"}</td>
                    <td className={`${td} text-right`}>
                      {y.status === "ready" && can("accounting:create") && <Button variant="secondary" className="h-7 text-xs" onClick={() => setClosing(y)}>Close year</Button>}
                      {y.status === "closed" && y.canReopen && can("accounting:delete") && <Button variant="ghost" className="h-7 text-xs" onClick={() => setReopening(y)}>Reopen</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </NeedBranch>
      {closing && (
        <Modal title={`Close ${closing.label}?`} width="sm" onClose={() => setClosing(null)} footer={<><Button variant="secondary" onClick={() => setClosing(null)}>Cancel</Button><Button loading={busy} onClick={() => void close()}>Close year</Button></>}>
          <div className="space-y-2 text-[13px] text-ink-soft">
            <p>The {closing.netProfit >= 0 ? "profit" : "loss"} of <strong className="text-ink">{formatPaise(Math.abs(closing.netProfit))}</strong> will be moved to Retained Earnings.</p>
            <p>Nothing dated {formatDate(closing.from)} to {formatDate(closing.to)} can be posted or reversed afterwards, including customer receipts. An administrator can reopen the year if something was missed.</p>
          </div>
        </Modal>
      )}
      {reopening && <ReasonModal title={`Reopen ${reopening.label}`} button="Reopen year" note="The closing entry is reversed and the year accepts entries again. The reopening and your reason stay on record."
        onClose={() => setReopening(null)} onSubmit={async (reason) => { await api("/accounting/year-end/reopen", { body: { fyStart: reopening.fyStart, reason } }); setReopening(null); await load(); }} />}
    </div>
  );
}
