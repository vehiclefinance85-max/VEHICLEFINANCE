import { formatPaise, paiseToDecimal, type Paise } from "./finance.js";

/* Reports are described once, on the server, as data: columns, filters and a query. The browser, the CSV/Excel/PDF exports
   and the print view all read the same description, so they cannot disagree about what a column is. */

export type ReportColType = "text" | "money" | "date" | "month" | "int" | "percent";
export interface ReportColumn {
  key: string;
  label: string;
  type: ReportColType;
  /** Summed into the totals row. */
  total?: boolean;
}
export type ReportCell = string | number | null;
export type ReportRow = Record<string, ReportCell>;

export type ReportFilter =
  /** from/to date range, or a single "as on" date (sent as `to`). */
  | { kind: "period"; label: string; range: "fy" | "asOn" }
  | { kind: "customer" }
  | { kind: "account" }
  /** With no allLabel the first option is the default and a value is always sent. `dynamic: "books"` loads the receipt books. */
  | { kind: "select"; key: "status" | "bucket" | "bookId" | "mode"; label: string; options: { value: string; label: string }[]; allLabel?: string; dynamic?: "books" };

export type ReportGroup = "Customers and vehicles" | "Finance" | "Collections" | "Accounts";

export interface ReportMeta {
  slug: string;
  title: string;
  description: string;
  group: ReportGroup;
  filters: ReportFilter[];
  columns: ReportColumn[];
  /** True for reports that span every branch the user can access and so need no branch selected. */
  allBranches?: boolean;
  /** Set for reports that already have a dedicated page elsewhere in the application. */
  path?: string;
}

export interface ReportResult {
  slug: string;
  title: string;
  /** Company name from Settings, blank if not set. */
  companyName: string;
  /** Branch name, or "All branches". */
  branchLabel: string;
  from: string | null;
  to: string | null;
  columns: ReportColumn[];
  rows: ReportRow[];
  total: number;
  page: number;
  pageSize: number;
  totals: Record<string, number> | null;
  /** Human-readable filters in force, for the heading of printed and exported copies. */
  filtersText: string[];
  generatedAt: string;
  note?: string;
}

export const REPORT_ROW_LIMIT = 10_000;
export interface CatalogEntry extends Omit<ReportMeta, "columns" | "path"> { path: string | null; canExport: boolean }

/** Search, then sort. Text columns compare naturally (A2 before A10); money, counts and percentages numerically; blanks last. */
export function applyView(rows: ReportRow[], columns: ReportColumn[], opts: { search?: string | undefined; sort?: string | undefined; dir?: "asc" | "desc" | undefined }): ReportRow[] {
  let out = rows;
  const q = opts.search?.trim().toLowerCase();
  if (q) {
    const textCols = columns.filter((c) => c.type === "text" || c.type === "date" || c.type === "month").map((c) => c.key);
    out = out.filter((r) => textCols.some((k) => String(r[k] ?? "").toLowerCase().includes(q)));
  }
  const col = columns.find((c) => c.key === opts.sort);
  if (col) {
    const sign = opts.dir === "desc" ? -1 : 1;
    const numeric = col.type === "money" || col.type === "int" || col.type === "percent";
    out = [...out].sort((a, b) => {
      const x = a[col.key], y = b[col.key];
      if (x === null || x === undefined || x === "") return y === null || y === undefined || y === "" ? 0 : 1;
      if (y === null || y === undefined || y === "") return -1;
      return sign * (numeric ? Number(x) - Number(y) : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: "base" }));
    });
  }
  return out;
}

export function totalsOf(rows: ReportRow[], columns: ReportColumn[]): Record<string, number> | null {
  const cols = columns.filter((c) => c.total);
  if (cols.length === 0) return null;
  const t: Record<string, number> = {};
  for (const c of cols) t[c.key] = rows.reduce((s, r) => s + Number(r[c.key] ?? 0), 0);
  return t;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const ddmmyyyy = (iso: string): string => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : iso);

/**
 * How a cell reads in a table, a PDF or a print-out. `rupee` keeps the symbol for the screen; PDF's standard fonts have no
 * rupee glyph, so exports use the plain number and say "Rs." in the heading.
 */
export function formatCell(value: ReportCell, type: ReportColType, rupee = true): string {
  if (value === null || value === undefined || value === "") return "";
  switch (type) {
    case "money": { const s = formatPaise(Number(value) as Paise); return rupee ? s : s.replace("₹", ""); }
    case "int": return String(Number(value));
    case "percent": return `${Number(Number(value).toFixed(2))}%`;
    case "date": return ddmmyyyy(String(value));
    case "month": return /^\d{4}-\d{2}$/.test(String(value)) ? `${MONTHS[Number(String(value).slice(5, 7)) - 1]} ${String(value).slice(0, 4)}` : String(value);
    default: return String(value);
  }
}

/** For CSV: money as plain decimals, dates as given, so a spreadsheet reads them as numbers. */
export function csvValue(value: ReportCell, type: ReportColType): string | number {
  if (value === null || value === undefined) return "";
  if (type === "money") return paiseToDecimal(Number(value));
  if (type === "int" || type === "percent") return Number(value);
  return String(value);
}
