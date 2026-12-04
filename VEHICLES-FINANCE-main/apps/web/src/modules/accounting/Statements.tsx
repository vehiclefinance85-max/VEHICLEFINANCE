import { useState } from "react";
import { Link } from "react-router-dom";
import { formatPaise, type BalanceSheet, type ProfitLoss, type StatementRow } from "@vfe/shared";
import { PageHeader } from "@/components/PageHeader";
import { dateInput, todayIST } from "./labels";
import { CsvButton, Err, NeedBranch, Range, td, useReport } from "./Reports";

const fyStart = (): string => { const t = todayIST(); const y = Number(t.slice(0, 4)); return `${Number(t.slice(5, 7)) >= 4 ? y : y - 1}-04-01`; };

function Rows({ rows, empty }: { rows: StatementRow[]; empty: string }) {
  if (rows.length === 0) return <tr><td colSpan={2} className={`${td} text-ink-faint`}>{empty}</td></tr>;
  return (
    <>
      {rows.map((r) => (
        <tr key={r.accountId} className="border-t border-line">
          <td className={td}><Link className="text-navy-700 hover:underline" to={`/accounting/ledger?accountId=${r.accountId}`}>{r.name}</Link> <span className="text-xs text-ink-faint">{r.code}</span></td>
          <td className={`${td} text-right tabular-nums`}>{formatPaise(r.amount)}</td>
        </tr>
      ))}
    </>
  );
}
const Head = ({ children }: { children: string }) => <tr className="bg-gray-50"><th colSpan={2} scope="colgroup" className="px-3 py-1.5 text-left text-xs font-medium uppercase tracking-wide text-ink-soft">{children}</th></tr>;
const Total = ({ label, value, strong }: { label: string; value: number; strong?: boolean }) => (
  <tr className={`border-t border-line ${strong ? "bg-gray-50 font-semibold" : "font-medium"}`}><td className={td}>{label}</td><td className={`${td} text-right tabular-nums`}>{formatPaise(value)}</td></tr>
);

export function ProfitLossPage() {
  const [from, setFrom] = useState(fyStart());
  const [to, setTo] = useState(todayIST());
  const q = `from=${from}&to=${to}`;
  const { data: pl, error } = useReport<ProfitLoss>("/accounting/profit-loss", q);
  return (
    <div>
      <PageHeader title="Profit and Loss" description="Income earned and expenditure incurred in the period, from posted entries. Year-end closing entries are left out, so a closed year still shows its result." />
      <NeedBranch>
        <div className="mb-3 flex flex-wrap items-center gap-2"><Range from={from} to={to} setFrom={setFrom} setTo={setTo} /><CsvButton path="/accounting/profit-loss" query={q} file="profit-and-loss.csv" /></div>
        <Err msg={error} />
        {pl && (
          <div className="max-w-2xl overflow-x-auto rounded border border-line bg-white" data-testid="profit-loss">
            <table className="w-full text-[13px]">
              <caption className="sr-only">Profit and loss from {from} to {to}</caption>
              <tbody>
                <Head>Income</Head>
                <Rows rows={pl.income} empty="No income in this period." />
                <Total label="Total income" value={pl.totalIncome} />
                <Head>Expenditure</Head>
                <Rows rows={pl.expense} empty="No expenditure in this period." />
                <Total label="Total expenditure" value={pl.totalExpense} />
                <Total strong label={pl.netProfit >= 0 ? "Net profit" : "Net loss"} value={Math.abs(pl.netProfit)} />
              </tbody>
            </table>
          </div>
        )}
      </NeedBranch>
    </div>
  );
}

export function BalanceSheetPage() {
  const [asOn, setAsOn] = useState(todayIST());
  const q = `asOn=${asOn}`;
  const { data: bs, error } = useReport<BalanceSheet>("/accounting/balance-sheet", q);
  return (
    <div>
      <PageHeader title="Balance Sheet" description="What the branch owns, owes and is worth on a date, from posted entries." />
      <NeedBranch>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1 text-xs text-ink-soft">As on <input type="date" aria-label="As on date" value={asOn} max={todayIST()} onChange={(e) => e.target.value && setAsOn(e.target.value)} className={dateInput} /></label>
          <CsvButton path="/accounting/balance-sheet" query={q} file="balance-sheet.csv" />
        </div>
        <Err msg={error} />
        {bs && (
          <>
            <p role="status" className={`mb-3 rounded px-3 py-2 text-xs ${bs.balanced ? "bg-ok-bg text-ok" : "bg-bad-bg text-bad"}`}>{bs.balanced ? "The balance sheet agrees: assets equal liabilities plus capital." : "The balance sheet does not agree. Please report this."}</p>
            <div className="grid items-start gap-4 lg:grid-cols-2" data-testid="balance-sheet">
              <div className="overflow-x-auto rounded border border-line bg-white">
                <table className="w-full text-[13px]">
                  <caption className="sr-only">Liabilities and capital as on {asOn}</caption>
                  <tbody>
                    <Head>Liabilities</Head>
                    <Rows rows={bs.liabilities} empty="No liabilities." />
                    <Total label="Total liabilities" value={bs.totalLiabilities} />
                    <Head>Capital and reserves</Head>
                    <Rows rows={bs.capital} empty="No capital entered." />
                    {bs.unclosedProfit !== 0 && (
                      <tr className="border-t border-line"><td className={td}>{bs.unclosedProfit >= 0 ? "Profit" : "Loss"} of years not yet closed</td><td className={`${td} text-right tabular-nums`}>{formatPaise(bs.unclosedProfit)}</td></tr>
                    )}
                    <Total label="Total capital and reserves" value={bs.totalCapital} />
                    <Total strong label="Total liabilities and capital" value={bs.totalLiabilitiesAndCapital} />
                  </tbody>
                </table>
              </div>
              <div className="overflow-x-auto rounded border border-line bg-white">
                <table className="w-full text-[13px]">
                  <caption className="sr-only">Assets as on {asOn}</caption>
                  <tbody>
                    <Head>Assets</Head>
                    <Rows rows={bs.assets} empty="No assets." />
                    <Total strong label="Total assets" value={bs.totalAssets} />
                  </tbody>
                </table>
              </div>
            </div>
            <p className="mt-3 max-w-3xl text-xs text-ink-soft">The sheet shows what has been posted to the books. Loan disbursements and customer receipts are posted automatically (interest is recognised as it is collected); expenses and other entries are posted with vouchers, and the opening balances carry what existed before the books started here.</p>
          </>
        )}
      </NeedBranch>
    </div>
  );
}
