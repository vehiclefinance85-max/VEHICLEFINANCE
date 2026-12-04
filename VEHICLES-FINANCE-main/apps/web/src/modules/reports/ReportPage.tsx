import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Download, Printer } from "lucide-react";
import { formatCell, type CatalogEntry, type ReportFilter, type ReportResult } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { AccountPicker, type PickedAccount } from "@/components/AccountPicker";
import { CustomerPicker, type PickedCustomer } from "@/components/CustomerPicker";
import { DataTable, type Column } from "@/components/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { useFinancialYear } from "@/lib/financialYear";
import { ApiError, api, download } from "@/lib/api";
import { dateInput } from "@/modules/accounting/labels";
import { formatDate } from "@/modules/customers/labels";
import { todayIST } from "@/modules/transactions/labels";

const PAGE = 25;
const msg = (e: unknown, fallback: string): string => (e instanceof ApiError ? (e.fields ? Object.values(e.fields)[0] ?? e.message : e.message) : fallback);
const right = (t: string): boolean => t === "money" || t === "int" || t === "percent";

export function ReportPage() {
  const { slug = "" } = useParams();
  const { branchId } = useAuth();
  const { fy } = useFinancialYear();
  const [meta, setMeta] = useState<CatalogEntry | null | undefined>(undefined);
  const [books, setBooks] = useState<{ id: string; code: string; description: string | null }[]>([]);

  useEffect(() => {
    let off = false;
    api<{ reports: CatalogEntry[] }>("/reports/catalog").then((r) => !off && setMeta(r.reports.find((x) => x.slug === slug && x.path === null) ?? null)).catch(() => !off && setMeta(null));
    return () => { off = true; };
  }, [slug]);
  useEffect(() => {
    if (!branchId || !meta?.filters.some((f) => f.kind === "select" && f.dynamic === "books")) return;
    let off = false;
    api<{ rows: { id: string; code: string; description: string | null }[] }>("/reports/books").then((r) => !off && setBooks(r.rows)).catch(() => undefined);
    return () => { off = true; };
  }, [branchId, meta]);

  if (meta === undefined) return <p className="text-sm text-ink-soft">Loading…</p>;
  if (meta === null) return (
    <div>
      <PageHeader title="Report not found" description="This report does not exist, or your role cannot open it." />
      <Link to="/reports" className="text-sm text-navy-700 hover:underline">Back to Reports</Link>
    </div>
  );
  return <Viewer key={`${meta.slug}-${fy.label}`} meta={meta} books={books} fyFrom={fy.from} fyTo={fy.to} branchId={branchId} />;
}

function Viewer({ meta, books, fyFrom, fyTo, branchId }: { meta: CatalogEntry; books: { id: string; code: string; description: string | null }[]; fyFrom: string; fyTo: string; branchId: string | null }) {
  const today = todayIST();
  const period = meta.filters.find((f): f is Extract<ReportFilter, { kind: "period" }> => f.kind === "period");
  const [from, setFrom] = useState(fyFrom);
  const [to, setTo] = useState(today < fyFrom ? fyFrom : today > fyTo ? fyTo : today);
  const [asOn, setAsOn] = useState(today);
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [account, setAccount] = useState<PickedAccount | null>(null);
  const [sel, setSel] = useState<Record<string, string>>({});
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" }>({ key: "", dir: "asc" });
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<ReportResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [printRows, setPrintRows] = useState<ReportResult | null>(null);
  const { can } = useAuth();
  const needsBranch = !meta.allBranches;

  useEffect(() => { const t = setTimeout(() => { setSearch(text); setPage(1); }, 300); return () => clearTimeout(t); }, [text]);

  const base = useMemo(() => {
    const p = new URLSearchParams();
    if (period?.range === "fy") { p.set("from", from); p.set("to", to); }
    if (period?.range === "asOn") p.set("to", asOn);
    if (customer) p.set("customerId", customer.id);
    if (account) p.set("accountId", account.id);
    for (const [k, v] of Object.entries(sel)) if (v) p.set(k, v);
    if (search.trim()) p.set("search", search.trim());
    if (sort.key) { p.set("sort", sort.key); p.set("dir", sort.dir); }
    return p;
  }, [period?.range, from, to, asOn, customer, account, sel, search, sort]);
  const key = base.toString();
  const path = `/reports/${meta.slug}`;

  useEffect(() => {
    if (needsBranch && !branchId) { setResult(null); return; }
    let off = false;
    setLoading(true);
    const p = new URLSearchParams(key); p.set("page", String(page)); p.set("pageSize", String(PAGE));
    api<ReportResult>(`${path}?${p}`)
      .then((r) => { if (!off) { setResult(r); setError(null); } })
      .catch((e) => { if (!off) { setResult(null); setError(msg(e, "Could not load the report.")); } })
      .finally(() => !off && setLoading(false));
    return () => { off = true; };
  }, [key, page, branchId, needsBranch, path]);

  const change = (fn: () => void): void => { fn(); setPage(1); };
  const onSort = (k: string): void => change(() => setSort((s) => (s.key === k ? { key: k, dir: s.dir === "asc" ? "desc" : "asc" } : { key: k, dir: "asc" })));

  const exportAs = async (format: "csv" | "xlsx" | "pdf"): Promise<void> => {
    setBusy(format); setExportError(null);
    try {
      const p = new URLSearchParams(key); p.set("format", format);
      await download(`${path}?${p}`, `${meta.slug}-${todayIST()}.${format}`);
    } catch (e) { setExportError(msg(e, "Could not export.")); } finally { setBusy(null); }
  };

  const printAll = async (): Promise<void> => {
    setBusy("print"); setExportError(null);
    try {
      let rows: ReportResult["rows"] = [];
      let first: ReportResult | null = null;
      for (let pg = 1; ; pg++) {
        const p = new URLSearchParams(key); p.set("page", String(pg)); p.set("pageSize", "100");
        const r = await api<ReportResult>(`${path}?${p}`);
        first ??= r;
        rows = rows.concat(r.rows);
        if (rows.length >= r.total || r.rows.length === 0) break;
      }
      setPrintRows({ ...first!, rows });
    } catch (e) { setExportError(msg(e, "Could not prepare the print-out.")); setBusy(null); }
  };
  useEffect(() => {
    if (!printRows) return;
    const clear = (): void => { setPrintRows(null); setBusy(null); };
    window.addEventListener("afterprint", clear, { once: true });
    const t = setTimeout(() => window.print(), 100);
    return () => { clearTimeout(t); window.removeEventListener("afterprint", clear); };
  }, [printRows]);

  const columns: Column<ReportResult["rows"][number]>[] = (result?.columns ?? []).map((c) => ({
    key: c.key, header: c.label, sortable: true, align: right(c.type) ? "right" : "left",
    render: (r) => {
      const t = formatCell(r[c.key] ?? null, c.type) || "—";
      return c.type === "text" ? t : <span className="whitespace-nowrap">{t}</span>;
    },
  }));

  const filterControls = meta.filters.map((f, i) => {
    if (f.kind === "period") {
      return f.range === "fy" ? (
        <div key={i} className="flex items-end gap-2">
          <label className="text-xs text-ink-soft">From<input type="date" aria-label="From date" value={from} max={to} onChange={(e) => change(() => setFrom(e.target.value))} className={`${dateInput} mt-1 block`} /></label>
          <label className="text-xs text-ink-soft">To<input type="date" aria-label="To date" value={to} min={from} onChange={(e) => change(() => setTo(e.target.value))} className={`${dateInput} mt-1 block`} /></label>
        </div>
      ) : (
        <label key={i} className="text-xs text-ink-soft">{f.label}<input type="date" aria-label={f.label} value={asOn} onChange={(e) => change(() => setAsOn(e.target.value))} className={`${dateInput} mt-1 block`} /></label>
      );
    }
    if (f.kind === "customer") return <div key={i} className="w-64"><CustomerPicker label="Customer" value={customer} onChange={(c) => change(() => { setCustomer(c); })} /></div>;
    if (f.kind === "account") return <div key={i} className="w-64"><AccountPicker label="Account" value={account} filter="" onChange={(a) => change(() => setAccount(a))} /></div>;
    const options = f.dynamic === "books" ? books.map((b) => ({ value: b.id, label: b.description ? `${b.code} — ${b.description}` : b.code })) : f.options;
    const value = sel[f.key] ?? (f.allLabel ? "" : f.options[0]?.value ?? "");
    return (
      <label key={i} className="text-xs text-ink-soft">{f.label}
        <select aria-label={f.label} value={value} onChange={(e) => change(() => { setSel((s) => ({ ...s, [f.key]: e.target.value })); if (f.key === "bookId") setSort({ key: "", dir: "asc" }); })} className={`${dateInput} mt-1 block h-8`}>
          {f.allLabel && <option value="">{f.allLabel}</option>}
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </label>
    );
  });

  const totals = result?.totals && result.columns.filter((c) => c.key in result.totals!);
  return (
    <div className="no-print-wrapper">
      <div className="no-print">
        <Link to="/reports" className="mb-2 inline-flex items-center gap-1 text-xs text-navy-700 hover:underline"><ArrowLeft className="h-3.5 w-3.5" aria-hidden /> All reports</Link>
        <PageHeader title={meta.title} description={meta.description} actions={
          <>
            <Button variant="secondary" className="h-8 text-xs" onClick={() => void printAll()} loading={busy === "print"} disabled={!result || result.total === 0}><Printer className="h-4 w-4" /> Print</Button>
            {meta.canExport && (["pdf", "xlsx", "csv"] as const).map((f) => (
              <Button key={f} variant="secondary" className="h-8 text-xs" onClick={() => void exportAs(f)} loading={busy === f} disabled={!result || result.total === 0}><Download className="h-4 w-4" /> {f === "xlsx" ? "Excel" : f.toUpperCase()}</Button>
            ))}
          </>
        } />
        {needsBranch && !branchId ? (
          <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar first.</p>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-end gap-4 rounded border border-line bg-white p-3">
              {filterControls}
              <label className="ml-auto text-xs text-ink-soft">Search
                <input type="search" aria-label="Search report" placeholder="Search the text columns" value={text} onChange={(e) => setText(e.target.value)} className={`${dateInput} mt-1 block w-60`} />
              </label>
            </div>
            {error && <p role="alert" className="mb-3 text-sm text-bad">{error}</p>}
            {exportError && <p role="alert" className="mb-3 text-sm text-bad">{exportError}</p>}
            {result?.note && <p className="mb-3 text-xs text-ink-soft">{result.note}</p>}
            <DataTable columns={columns} rows={result?.rows ?? []} rowKey={(r) => JSON.stringify(r)} loading={loading} total={result?.total ?? 0} page={page} pageSize={PAGE} onPage={setPage} sort={sort} onSort={onSort}
              empty={{ title: search ? "No matching rows" : "Nothing to report", hint: "No records match these filters." }} />
            {totals && result && result.total > 0 && (
              <p data-testid="report-totals" className="mt-3 flex flex-wrap gap-x-6 gap-y-1 rounded border border-line bg-white px-4 py-2 text-xs text-ink-soft">
                <b className="text-ink">Total of {result.total} {result.total === 1 ? "row" : "rows"}</b>
                {totals.map((c) => <span key={c.key}>{c.label} <b className="tabular-nums text-ink">{formatCell(result.totals![c.key]!, c.type)}</b></span>)}
              </p>
            )}
          </>
        )}
      </div>
      {printRows && <PrintSheet r={printRows} />}
    </div>
  );
}

function PrintSheet({ r }: { r: ReportResult }) {
  return (
    <div className="print-area print-sheet" data-testid="print-sheet">
      <h1 style={{ fontSize: "14pt", fontWeight: "bold", margin: 0 }}>{r.title}</h1>
      <p style={{ margin: "2pt 0 6pt" }}>
        {[`Branch: ${r.branchLabel}`, r.from && r.to ? `Period: ${formatDate(r.from)} to ${formatDate(r.to)}` : r.to ? `As on: ${formatDate(r.to)}` : "", ...r.filtersText, "Amounts in Rs."].filter(Boolean).join("   |   ")}
      </p>
      <table>
        <thead><tr>{r.columns.map((c) => <th key={c.key} className={right(c.type) ? "num" : ""}>{c.label}</th>)}</tr></thead>
        <tbody>
          {r.rows.map((row, i) => <tr key={i}>{r.columns.map((c) => <td key={c.key} className={right(c.type) ? "num" : ""}>{formatCell(row[c.key] ?? null, c.type, false)}</td>)}</tr>)}
        </tbody>
        {r.totals && (
          <tfoot><tr>{r.columns.map((c, i) => <td key={c.key} className={right(c.type) ? "num" : ""}>{i === 0 ? "Total" : c.key in r.totals! ? formatCell(r.totals![c.key]!, c.type, false) : ""}</td>)}</tr></tfoot>
        )}
      </table>
      <p style={{ marginTop: "6pt", fontSize: "8pt" }}>{r.note ? `${r.note}  ` : ""}Printed {new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</p>
    </div>
  );
}
