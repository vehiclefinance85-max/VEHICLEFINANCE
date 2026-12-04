import { useEffect, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Download } from "lucide-react";
import {
  formatPaise, voucherTypeLabel,
  type ClosureRow, type CustomerLedger, type DayBook, type LedgerReport, type OutstandingRow, type TrialBalance,
} from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { CustomerPicker, type PickedCustomer } from "@/components/CustomerPicker";
import { DataTable, type Column } from "@/components/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { PAGE_SIZE, useServerList } from "@/hooks/useServerList";
import { ApiError, api, download } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";
import { todayIST } from "@/modules/transactions/labels";
import { VoucherBadge, dateInput, optionLabel, useAccountOptions } from "./labels";

const fyStart = (): string => { const t = todayIST(); const y = Number(t.slice(0, 4)); return `${Number(t.slice(5, 7)) >= 4 ? y : y - 1}-04-01`; };
export const amt = (p: number): string => (p === 0 ? "" : formatPaise(p).replace("₹", ""));

export function NeedBranch({ children }: { children: ReactNode }) {
  const { branchId } = useAuth();
  return branchId ? <>{children}</> : <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar first.</p>;
}

export function useReport<T>(path: string, query: string, enabled = true): { data: T | null; error: string | null } {
  const { branchId } = useAuth();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!branchId || !enabled) { setData(null); return; }
    let cancelled = false;
    api<T>(`${path}?${query}`)
      .then((r) => { if (!cancelled) { setData(r); setError(null); } })
      .catch((e) => { if (!cancelled) { setData(null); setError(e instanceof ApiError ? (e.fields ? Object.values(e.fields)[0] ?? e.message : e.message) : "Could not load."); } });
    return () => { cancelled = true; };
  }, [path, query, branchId, enabled]);
  return { data, error };
}

export function Range({ from, to, setFrom, setTo }: { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void }) {
  return (
    <>
      <label className="flex items-center gap-1 text-xs text-ink-soft">From <input type="date" aria-label="From date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={dateInput} /></label>
      <label className="flex items-center gap-1 text-xs text-ink-soft">To <input type="date" aria-label="To date" value={to} min={from} max={todayIST()} onChange={(e) => setTo(e.target.value)} className={dateInput} /></label>
    </>
  );
}

export function CsvButton({ path, query, file }: { path: string; query: string; file: string }) {
  const { can } = useAuth();
  const [err, setErr] = useState<string | null>(null);
  if (!can("accounting:export")) return null;
  return (
    <>
      <Button variant="secondary" className="h-8 text-xs" onClick={() => download(`${path}?${query}&format=csv`, file).catch((e) => setErr(e instanceof ApiError ? e.message : "Could not export."))}><Download className="h-4 w-4" /> Export CSV</Button>
      {err && <span role="alert" className="text-xs text-bad">{err}</span>}
    </>
  );
}

export const Err = ({ msg }: { msg: string | null }) => (msg ? <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{msg}</p> : null);
export const th = "px-3 py-2 font-medium";
export const td = "px-3 py-1.5";

/* ------------------------- General ledger / cash book / bank book ------------------------- */

export function LedgerPage({ mode }: { mode: "general" | "cash" | "bank" }) {
  const [params] = useSearchParams();
  const { options } = useAccountOptions();
  const [books, setBooks] = useState<{ id: string; code: string; name: string }[]>([]);
  const [accountId, setAccountId] = useState(params.get("accountId") ?? "");
  const [from, setFrom] = useState(fyStart());
  const [to, setTo] = useState(todayIST());
  const { branchId } = useAuth();

  useEffect(() => {
    if (mode === "general" || !branchId) return;
    let cancelled = false;
    api<{ accounts: { id: string; code: string; name: string }[] }>(`/accounting/books?kind=${mode}`).then((r) => {
      if (cancelled) return;
      setBooks(r.accounts);
      setAccountId((cur) => (r.accounts.some((a) => a.id === cur) ? cur : r.accounts[0]?.id ?? ""));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [mode, branchId]);

  const choices = mode === "general" ? options : books;
  const q = `accountId=${accountId}&from=${from}&to=${to}`;
  const { data: rep, error } = useReport<LedgerReport>("/accounting/ledger", q, Boolean(accountId));
  const title = mode === "general" ? "General Ledger" : mode === "cash" ? "Cash Book" : "Bank Book";
  const desc = mode === "general" ? "Every posted entry of one account, with a running balance." : mode === "cash" ? "All cash received and paid, with the balance in hand after each entry." : "All entries of a bank account, with the running bank balance.";
  const side = rep?.side === "dr" ? "Dr" : "Cr";

  return (
    <div>
      <PageHeader title={title} description={desc} />
      <NeedBranch>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <select aria-label="Account" value={accountId} onChange={(e) => setAccountId(e.target.value)} className={`${dateInput} min-w-56`}>
            {mode === "general" && <option value="">Choose an account</option>}
            {choices.map((a) => <option key={a.id} value={a.id}>{optionLabel(a)}</option>)}
          </select>
          <Range from={from} to={to} setFrom={setFrom} setTo={setTo} />
          {accountId && <CsvButton path="/accounting/ledger" query={q} file={`${title.toLowerCase().replace(/ /g, "-")}.csv`} />}
        </div>
        <Err msg={error} />
        {!accountId && <p className="text-sm text-ink-soft">Choose an account to see its ledger.</p>}
        {rep && (
          <div className="overflow-x-auto rounded border border-line bg-white">
            <table className="w-full text-[13px]">
              <thead className="bg-gray-50 text-xs text-ink-soft">
                <tr><th scope="col" className={`${th} text-left`}>Date</th><th scope="col" className={`${th} text-left`}>Voucher</th><th scope="col" className={`${th} text-left`}>Against</th><th scope="col" className={`${th} text-left`}>Narration</th><th scope="col" className={`${th} text-right`}>Debit</th><th scope="col" className={`${th} text-right`}>Credit</th><th scope="col" className={`${th} text-right`}>Balance ({side})</th></tr>
              </thead>
              <tbody>
                <tr className="border-t border-line bg-gray-50/60"><td className={td} colSpan={6}>Opening balance as on {formatDate(rep.from)}</td><td className={`${td} text-right tabular-nums`}>{formatPaise(rep.openingBalance)}</td></tr>
                {rep.entries.length === 0 && <tr className="border-t border-line"><td colSpan={7} className="px-3 py-6 text-center text-ink-faint">No entries in this period.</td></tr>}
                {rep.entries.map((e, i) => (
                  <tr key={`${e.voucherId}-${i}`} className="border-t border-line">
                    <td className={td}>{formatDate(e.date)}</td>
                    <td className={td}><Link className="text-navy-700 hover:underline" to={`/transactions/vouchers/${e.voucherId}`}>{e.voucherNo}</Link> <span className="text-xs text-ink-faint">{voucherTypeLabel(e.voucherType)}</span></td>
                    <td className={td}>{e.against}</td><td className={`${td} text-ink-soft`}>{e.narration ?? ""}</td>
                    <td className={`${td} text-right tabular-nums`}>{amt(e.debit)}</td><td className={`${td} text-right tabular-nums`}>{amt(e.credit)}</td><td className={`${td} text-right tabular-nums`}>{formatPaise(e.balance)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-line bg-gray-50 font-medium">
                <tr><td className={td} colSpan={4}>Totals · Closing balance</td><td className={`${td} text-right tabular-nums`}>{formatPaise(rep.totalDebit)}</td><td className={`${td} text-right tabular-nums`}>{formatPaise(rep.totalCredit)}</td><td className={`${td} text-right tabular-nums`}>{formatPaise(rep.closingBalance)} {side}</td></tr>
              </tfoot>
            </table>
          </div>
        )}
      </NeedBranch>
    </div>
  );
}

/* ------------------------------------ trial balance ------------------------------------ */

export function TrialBalancePage() {
  const [from, setFrom] = useState(fyStart());
  const [to, setTo] = useState(todayIST());
  const q = `from=${from}&to=${to}`;
  const { data: tb, error } = useReport<TrialBalance>("/accounting/trial-balance", q);
  return (
    <div>
      <PageHeader title="Trial Balance" description="Opening balance, the period's debits and credits, and the closing balance of every account that has entries. The two sides must agree." />
      <NeedBranch>
        <div className="mb-3 flex flex-wrap items-center gap-2"><Range from={from} to={to} setFrom={setFrom} setTo={setTo} /><CsvButton path="/accounting/trial-balance" query={q} file="trial-balance.csv" /></div>
        <Err msg={error} />
        {tb && (
          <>
            <p role="status" className={`mb-3 rounded px-3 py-2 text-xs ${tb.balanced ? "bg-ok-bg text-ok" : "bg-bad-bg text-bad"}`}>{tb.balanced ? "The trial balance agrees: debits equal credits." : "The trial balance does not agree. Please report this."}</p>
            <div className="overflow-x-auto rounded border border-line bg-white">
              <table className="w-full text-[13px]">
                <thead className="bg-gray-50 text-xs text-ink-soft">
                  <tr><th scope="col" rowSpan={2} className={`${th} text-left`}>Account</th><th scope="colgroup" colSpan={2} className={`${th} text-center`}>Opening</th><th scope="colgroup" colSpan={2} className={`${th} text-center`}>Period</th><th scope="colgroup" colSpan={2} className={`${th} text-center`}>Closing</th></tr>
                  <tr>{["Dr", "Cr", "Debit", "Credit", "Dr", "Cr"].map((h, i) => <th key={i} scope="col" className={`${th} text-right`}>{h}</th>)}</tr>
                </thead>
                <tbody>
                  {tb.rows.length === 0 && <tr className="border-t border-line"><td colSpan={7} className="px-3 py-6 text-center text-ink-faint">No entries yet.</td></tr>}
                  {tb.rows.map((r) => (
                    <tr key={r.accountId} className="border-t border-line">
                      <td className={td}><Link className="text-navy-700 hover:underline" to={`/accounting/ledger?accountId=${r.accountId}`}>{r.name}</Link> <span className="text-xs text-ink-faint">{r.code}</span></td>
                      {[r.openingDr, r.openingCr, r.debit, r.credit, r.closingDr, r.closingCr].map((v, i) => <td key={i} className={`${td} text-right tabular-nums`}>{amt(v)}</td>)}
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t border-line bg-gray-50 font-medium"><tr><td className={td}>Total</td>{[tb.totals.openingDr, tb.totals.openingCr, tb.totals.debit, tb.totals.credit, tb.totals.closingDr, tb.totals.closingCr].map((v, i) => <td key={i} className={`${td} text-right tabular-nums`}>{formatPaise(v)}</td>)}</tr></tfoot>
              </table>
            </div>
          </>
        )}
      </NeedBranch>
    </div>
  );
}

/* -------------------------------------- day book -------------------------------------- */

export function DayBookPage() {
  const [date, setDate] = useState(todayIST());
  const { data: db, error } = useReport<DayBook>("/accounting/day-book", `date=${date}`);
  return (
    <div>
      <PageHeader title="Day Book" description="Every voucher of one day with its debit and credit lines, including customer receipts. Reversed vouchers are shown but not counted." />
      <NeedBranch>
        <div className="mb-3 flex items-center gap-2">
          <label className="flex items-center gap-1 text-xs text-ink-soft">Date <input type="date" aria-label="Date" value={date} max={todayIST()} onChange={(e) => e.target.value && setDate(e.target.value)} className={dateInput} /></label>
          <Button variant="secondary" className="h-8 text-xs" onClick={() => setDate(todayIST())}>Today</Button>
        </div>
        <Err msg={error} />
        {db && (
          <div className="space-y-3">
            {db.vouchers.length === 0 && <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">No vouchers on {formatDate(db.date)}.</p>}
            {db.vouchers.map((v) => (
              <div key={v.id} className={`rounded border border-line bg-white ${v.status === "reversed" ? "opacity-60" : ""}`}>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2 text-[13px]">
                  <span><Link className="font-medium text-navy-700 hover:underline" to={`/transactions/vouchers/${v.id}`}>{v.voucherNo}</Link> <span className="text-ink-faint">{voucherTypeLabel(v.voucherType)}</span> {v.status === "reversed" && <VoucherBadge value="reversed" />}</span>
                  <span className="text-xs text-ink-soft">{v.narration}</span>
                </div>
                <table className="w-full text-[13px]"><tbody>
                  {v.lines.map((l, i) => <tr key={i}><td className={`${td} ${l.credit > 0 ? "pl-8" : ""}`}>{l.accountName}</td><td className={`${td} w-32 text-right tabular-nums`}>{amt(l.debit)}</td><td className={`${td} w-32 text-right tabular-nums`}>{amt(l.credit)}</td></tr>)}
                </tbody></table>
              </div>
            ))}
            {db.vouchers.length > 0 && <p className="text-right text-[13px] font-medium">Total debit <span className="tabular-nums">{formatPaise(db.totalDebit)}</span> · Total credit <span className="tabular-nums">{formatPaise(db.totalCredit)}</span></p>}
          </div>
        )}
      </NeedBranch>
    </div>
  );
}

/* ----------------------------------- customer ledger ----------------------------------- */

export function CustomerLedgerPage() {
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const { data: cl, error } = useReport<CustomerLedger>("/accounting/customer-ledger", `customerId=${customer?.id ?? ""}`, Boolean(customer));
  return (
    <div>
      <PageHeader title="Customer Ledger" description="What a customer was asked to pay (each installment as it falls due) against what they have paid. A positive balance is what the customer owes now; a negative balance is paid in advance." />
      <NeedBranch>
        <div className="mb-4 max-w-md"><CustomerPicker label="Customer" value={customer} onChange={setCustomer} /></div>
        <Err msg={error} />
        {cl && (
          <>
            <div className="mb-3 grid gap-3 sm:grid-cols-4">
              {[["Demanded so far", cl.totalDemanded], ["Received", cl.totalReceived], [cl.dueBalance >= 0 ? "Balance due" : "Paid in advance", Math.abs(cl.dueBalance)], ["Falling due later", cl.notYetDue]].map(([k, v]) => (
                <div key={String(k)} className="rounded border border-line bg-white p-3"><p className="text-xs text-ink-faint">{k}</p><p className="mt-0.5 text-base font-semibold tabular-nums">{formatPaise(v as number)}</p></div>
              ))}
            </div>
            <div className="overflow-x-auto rounded border border-line bg-white">
              <table className="w-full text-[13px]">
                <thead className="bg-gray-50 text-xs text-ink-soft"><tr><th scope="col" className={`${th} text-left`}>Date</th><th scope="col" className={`${th} text-left`}>Account</th><th scope="col" className={`${th} text-left`}>Particulars</th><th scope="col" className={`${th} text-right`}>Demand</th><th scope="col" className={`${th} text-right`}>Received</th><th scope="col" className={`${th} text-right`}>Balance</th></tr></thead>
                <tbody>
                  {cl.rows.length === 0 && <tr className="border-t border-line"><td colSpan={6} className="px-3 py-6 text-center text-ink-faint">Nothing has fallen due or been received yet.</td></tr>}
                  {cl.rows.map((r, i) => (
                    <tr key={i} className={`border-t border-line ${r.reversed ? "text-ink-faint line-through" : ""}`}>
                      <td className={td}>{formatDate(r.date)}</td><td className={td}>{r.accountNo}</td>
                      <td className={td}>{r.kind === "receipt" && r.refId ? <Link className="text-navy-700 hover:underline" to={`/transactions/receipts/${r.refId}`}>{r.ref}</Link> : r.ref} <span className="text-xs text-ink-faint">{r.detail}{r.reversed ? " · reversed" : ""}</span></td>
                      <td className={`${td} text-right tabular-nums`}>{amt(r.debit)}</td><td className={`${td} text-right tabular-nums`}>{amt(r.credit)}</td><td className={`${td} text-right tabular-nums`}>{formatPaise(r.balance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </NeedBranch>
    </div>
  );
}

/* ------------------------------ outstanding / closures lists ------------------------------ */

export function OutstandingPage() {
  const list = useServerList<OutstandingRow>("/accounting/outstanding", { key: "outstanding", dir: "desc" });
  const [totals, setTotals] = useState<{ o: number; od: number } | null>(null);
  const { can, branchId } = useAuth();
  useEffect(() => {
    if (!branchId) return;
    const p = new URLSearchParams(list.exportQuery()); p.set("pageSize", "1");
    let cancelled = false;
    api<{ totalOutstanding: number; totalOverdue: number }>(`/accounting/outstanding?${p}`).then((r) => !cancelled && setTotals({ o: r.totalOutstanding, od: r.totalOverdue })).catch(() => undefined);
    return () => { cancelled = true; };
  }, [branchId, list.rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const columns: Column<OutstandingRow>[] = [
    { key: "accountNo", header: "Account", sortable: true, render: (r) => <Link className="text-navy-700 hover:underline" to={`/finance/accounts/${r.accountId}`}>{r.accountNo}</Link> },
    { key: "customerName", header: "Customer", sortable: true },
    { key: "vehicleLabel", header: "Vehicle" },
    { key: "totalPayable", header: "Total payable", sortable: true, align: "right", render: (r) => formatPaise(r.totalPayable) },
    { key: "received", header: "Received", align: "right", render: (r) => formatPaise(r.received) },
    { key: "outstanding", header: "Outstanding", sortable: true, align: "right", render: (r) => formatPaise(r.outstanding) },
    { key: "overdue", header: "Overdue", sortable: true, align: "right", render: (r) => (r.overdue > 0 ? <span className="text-bad">{formatPaise(r.overdue)}</span> : "—") },
  ];
  return (
    <div>
      <PageHeader title="Outstanding Balances" description="Amount still to be received on every live finance account, and how much of it is overdue."
        actions={can("accounting:export") && branchId ? <CsvButton path="/accounting/outstanding" query={list.exportQuery()} file="outstanding-balances.csv" /> : undefined} />
      <NeedBranch>
        <Err msg={list.error} />
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <input type="search" aria-label="Search accounts" placeholder="Account, customer or customer no" value={list.search} onChange={(e) => list.setSearch(e.target.value)} className={`${dateInput} w-72`} />
          {totals && <p className="ml-auto text-xs text-ink-soft">Outstanding <b className="tabular-nums text-ink">{formatPaise(totals.o)}</b> · Overdue <b className="tabular-nums text-bad">{formatPaise(totals.od)}</b></p>}
        </div>
        <DataTable<OutstandingRow> columns={columns} rows={list.rows} rowKey={(r) => r.accountId} loading={list.loading} total={list.total} page={list.page} pageSize={PAGE_SIZE} onPage={list.setPage} sort={list.sort} onSort={list.onSort}
          empty={{ title: list.filtered ? "No matching accounts" : "Nothing outstanding", hint: "No live finance account has a balance to receive." }} />
      </NeedBranch>
    </div>
  );
}

export function ClosuresPage() {
  const list = useServerList<ClosureRow>("/accounting/closures", { key: "closedOn", dir: "desc" });
  const { can, branchId } = useAuth();
  const columns: Column<ClosureRow>[] = [
    { key: "accountNo", header: "Account", sortable: true, render: (r) => <Link className="text-navy-700 hover:underline" to={`/finance/accounts/${r.accountId}`}>{r.accountNo}</Link> },
    { key: "customerName", header: "Customer", sortable: true },
    { key: "vehicleLabel", header: "Vehicle" },
    { key: "financeDate", header: "Financed on", sortable: true, render: (r) => formatDate(r.financeDate) },
    { key: "closedOn", header: "Closed on", sortable: true, render: (r) => formatDate(r.closedOn) },
    { key: "totalPayable", header: "Total payable", align: "right", render: (r) => formatPaise(r.totalPayable) },
    { key: "received", header: "Received", align: "right", render: (r) => formatPaise(r.received) },
  ];
  return (
    <div>
      <PageHeader title="Account Closure" description="Finance accounts that have been paid off and closed. A closed account takes no further receipts and cannot be reopened."
        actions={can("accounting:export") && branchId ? <CsvButton path="/accounting/closures" query={list.exportQuery()} file="account-closure.csv" /> : undefined} />
      <NeedBranch>
        <Err msg={list.error} />
        <div className="mb-3"><input type="search" aria-label="Search accounts" placeholder="Account or customer" value={list.search} onChange={(e) => list.setSearch(e.target.value)} className={`${dateInput} w-72`} /></div>
        <DataTable<ClosureRow> columns={columns} rows={list.rows} rowKey={(r) => r.accountId} loading={list.loading} total={list.total} page={list.page} pageSize={PAGE_SIZE} onPage={list.setPage} sort={list.sort} onSort={list.onSort}
          empty={{ title: list.filtered ? "No matching accounts" : "No closed accounts", hint: "An account appears here once it is fully paid and closed from its profile." }} />
      </NeedBranch>
    </div>
  );
}
