import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { PAYMENT_MODES, RECEIPT_ACCOUNT_STATUSES, formatPaise, paiseToDecimal, parsePaise, type AccountDues } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { AccountPicker, type PickedAccount } from "@/components/AccountPicker";
import { PageHeader } from "@/components/PageHeader";
import { Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SelectField, TextareaField } from "@/components/ui/FormControls";
import { ApiError, api } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";
import { todayIST } from "./labels";

interface Book { id: string; code: string; receiptFrom: number; receiptTo: number }
interface Collector { id: string; fullName: string; role: string }

export function ReceiptFormPage() {
  const { branchId, user } = useAuth();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const presetId = search.get("accountId") ?? "";
  const [account, setAccount] = useState<PickedAccount | null>(null);
  const [dues, setDues] = useState<AccountDues | null>(null);
  const [books, setBooks] = useState<Book[]>([]);
  const [collectors, setCollectors] = useState<Collector[]>([]);
  const [v, setV] = useState({ receiptDate: todayIST(), amount: "", paymentMode: "cash", bankName: "", instrumentNo: "", narration: "", collectedBy: "", bookId: "", bookReceiptNo: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per form: pressing Save twice, or a retry after a dropped connection, can never post two receipts.
  const key = useRef(crypto.randomUUID());

  useEffect(() => {
    if (!branchId) return;
    api<{ books: Book[] }>("/transactions/books").then((r) => setBooks(r.books)).catch(() => setBooks([]));
    api<{ collectors: Collector[] }>("/transactions/collectors").then((r) => setCollectors(r.collectors)).catch(() => setCollectors([]));
  }, [branchId]);

  useEffect(() => {
    if (!account || !branchId) { setDues(null); return; }
    let cancelled = false;
    api<{ dues: AccountDues }>(`/transactions/accounts/${account.id}/dues`).then((r) => !cancelled && setDues(r.dues)).catch(() => !cancelled && setDues(null));
    return () => { cancelled = true; };
  }, [account, branchId]);

  useEffect(() => {
    if (!presetId || !branchId) return;
    let cancelled = false;
    api<{ dues: AccountDues }>(`/transactions/accounts/${presetId}/dues`)
      .then((r) => !cancelled && setAccount({ id: r.dues.accountId, accountNo: r.dues.accountNo, customerName: r.dues.customerName, vehicleLabel: r.dues.vehicleLabel }))
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [presetId, branchId]);

  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => { setV((s) => ({ ...s, [k]: e.target.value })); setDuplicate(null); };
  const entered = useMemo(() => { try { return v.amount.trim() ? (parsePaise(v.amount) ?? 0) : 0; } catch { return 0; } }, [v.amount]);
  const quick = (paise: number) => setV((s) => ({ ...s, amount: paiseToDecimal(paise) }));
  const bank = ["cheque", "ecs_nach", "bank_transfer"].includes(v.paymentMode);
  const needsRef = v.paymentMode !== "cash";
  const eligible = dues ? (RECEIPT_ACCOUNT_STATUSES as readonly string[]).includes(dues.status) : true;
  const book = books.find((b) => b.id === v.bookId);

  if (!branchId) return <PageHeader title="New receipt" description="Select a branch in the top bar first." />;

  const submit = async (confirmDuplicate = false) => {
    setBusy(true);
    setErrors({});
    setFormError(null);
    try {
      const r = await api<{ id: string; receiptNo: string; fullyPaid: boolean }>("/transactions/receipts", {
        body: { accountId: account?.id ?? "", ...v, idempotencyKey: key.current, confirmDuplicate },
      });
      navigate(`/transactions/receipts/${r.id}`, { state: { notice: `Receipt ${r.receiptNo} recorded.`, fullyPaid: r.fullyPaid } });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 409 && !err.fields) {
          setDuplicate(err.message);
        } else {
          if (err.fields) setErrors(err.fields);
          setFormError(err.fields ? "Please correct the highlighted fields." : err.message);
        }
      } else setFormError("Could not reach the server. Please try again.");
      setBusy(false);
    }
  };

  const modeOptions = PAYMENT_MODES.map((m) => ({ value: m.value, label: m.label }));
  const bookOptions = [{ value: "", label: "No receipt book" }, ...books.map((b) => ({ value: b.id, label: `${b.code} (${b.receiptFrom}–${b.receiptTo})` }))];
  const collectorOptions = [{ value: "", label: user ? `Me (${user.fullName})` : "Me" }, ...collectors.filter((c) => c.id !== user?.id).map((c) => ({ value: c.id, label: c.fullName }))];

  return (
    <div className="max-w-4xl">
      <PageHeader title="New receipt" description="Record a payment received. It is applied to the oldest unpaid installments first; an amount larger than what is due is carried into the next installments as advance." />
      <form onSubmit={(e) => { e.preventDefault(); void submit(false); }} noValidate className="space-y-5">
        {formError && <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{formError}</p>}
        {duplicate && (
          <div role="alert" className="rounded border border-warn/40 bg-warn-bg px-3 py-3 text-xs text-warn">
            <p className="font-medium">Possible duplicate</p>
            <p className="mt-0.5">{duplicate}</p>
            <div className="mt-2 flex gap-2">
              <Button className="h-8" loading={busy} onClick={() => void submit(true)}>Yes, record it again</Button>
              <Button variant="secondary" className="h-8" onClick={() => setDuplicate(null)}>No, go back</Button>
            </div>
          </div>
        )}
        <Section title="Finance account" description="Active, defaulted or seized accounts can receive payments.">
          <AccountPicker label="Finance account" required value={account} onChange={(a) => { setAccount(a); setDuplicate(null); }} filter="receivable=true" error={errors.accountId} />
          {dues && (
            <>
              <dl className="mt-4 grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-4">
                <div><dt className="text-xs text-ink-faint">Customer</dt><dd>{dues.customerName}</dd></div>
                <div><dt className="text-xs text-ink-faint">Total payable</dt><dd className="tabular-nums">{formatPaise(dues.totalPayable)}</dd></div>
                <div><dt className="text-xs text-ink-faint">Received so far</dt><dd className="tabular-nums">{formatPaise(dues.received)}</dd></div>
                <div><dt className="text-xs text-ink-faint">Outstanding</dt><dd className="font-medium tabular-nums">{formatPaise(dues.outstanding)}</dd></div>
                <div><dt className="text-xs text-ink-faint">Overdue</dt><dd className={dues.overdueAmount > 0 ? "tabular-nums text-bad" : "tabular-nums"}>{formatPaise(dues.overdueAmount)} ({dues.overdueCount})</dd></div>
                <div className="sm:col-span-3"><dt className="text-xs text-ink-faint">Next installment</dt><dd>{dues.nextDue ? `No. ${dues.nextDue.seq}, due ${formatDate(dues.nextDue.dueDate)}, ${formatPaise(dues.nextDue.remaining)} to pay` : "Nothing left to pay"}</dd></div>
              </dl>
              {!eligible && <p className="mt-3 text-xs text-bad">This account is {dues.status}, so it cannot receive payments.</p>}
              {eligible && dues.outstanding === 0 && <p className="mt-3 text-xs text-ok">Fully paid. You can now close this account from its profile.</p>}
              {eligible && dues.outstanding > 0 && (
                <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-ink-faint">Quick fill:</span>
                  {dues.overdueAmount > 0 && <Button variant="secondary" className="h-7 px-2 text-xs" onClick={() => quick(dues.overdueAmount)}>Overdue {formatPaise(dues.overdueAmount)}</Button>}
                  {dues.nextDue && <Button variant="secondary" className="h-7 px-2 text-xs" onClick={() => quick(dues.nextDue!.remaining)}>Next installment {formatPaise(dues.nextDue.remaining)}</Button>}
                  <Button variant="secondary" className="h-7 px-2 text-xs" onClick={() => quick(dues.outstanding)}>Full outstanding {formatPaise(dues.outstanding)}</Button>
                </div>
              )}
            </>
          )}
        </Section>

        <Section title="Payment">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Receipt date" required type="date" max={todayIST()} value={v.receiptDate} onChange={set("receiptDate")} error={errors.receiptDate} />
            <Field label="Amount (₹)" required inputMode="decimal" placeholder="0.00" value={v.amount} onChange={set("amount")} error={errors.amount} hint={entered > 0 ? formatPaise(entered) : undefined} />
            <SelectField label="Payment mode" required options={modeOptions} value={v.paymentMode} onChange={set("paymentMode")} error={errors.paymentMode} />
            <SelectField label="Collected by" options={collectorOptions} value={v.collectedBy} onChange={set("collectedBy")} error={errors.collectedBy} />
            {needsRef && <Field label={v.paymentMode === "cheque" ? "Cheque number" : "Reference number"} required value={v.instrumentNo} onChange={set("instrumentNo")} error={errors.instrumentNo} maxLength={40} />}
            {bank && <Field label="Bank name" required value={v.bankName} onChange={set("bankName")} error={errors.bankName} maxLength={80} />}
          </div>
        </Section>

        <Section title="Receipt book" description="Optional. Use when the customer is also given a hand-written receipt.">
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label="Book" options={bookOptions} value={v.bookId} onChange={set("bookId")} error={errors.bookId} />
            <Field label="Receipt number in the book" inputMode="numeric" disabled={!v.bookId} value={v.bookReceiptNo} onChange={set("bookReceiptNo")} error={errors.bookReceiptNo} hint={book ? `Between ${book.receiptFrom} and ${book.receiptTo}` : undefined} />
          </div>
        </Section>

        <Section title="Narration">
          <TextareaField label="Narration" value={v.narration} onChange={set("narration")} error={errors.narration} maxLength={300} />
        </Section>

        <div className="flex gap-2">
          <Button type="submit" loading={busy && !duplicate} disabled={!account || !eligible || (dues?.outstanding === 0)}>Record receipt</Button>
          <Button variant="secondary" onClick={() => navigate("/transactions/receipts")}>Cancel</Button>
        </div>
      </form>
    </div>
  );
}
