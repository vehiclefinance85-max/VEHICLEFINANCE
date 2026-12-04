import type { ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Inbox } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";

export interface Column<T> {
  key: string;
  header: string;
  render?: (row: T) => ReactNode;
  sortable?: boolean;
  align?: "left" | "right";
}

interface Props<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  loading?: boolean;
  total: number;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  sort: { key: string; dir: "asc" | "desc" };
  onSort: (key: string) => void;
  rowActions?: (row: T) => ReactNode;
  empty: { title: string; hint?: string; action?: ReactNode };
}

export function DataTable<T>({ columns, rows, rowKey, loading, total, page, pageSize, onPage, sort, onSort, rowActions, empty }: Props<T>) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);

  return (
    <div className="rounded border border-line bg-white">
      <div className="max-h-[calc(100vh-18rem)] overflow-auto">
        <table className="w-full border-collapse text-left text-[13px]">
          <thead className="sticky top-0 z-10 bg-gray-50">
            <tr>
              {columns.map((c) => {
                const active = sort.key === c.key;
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
                    className={cn("whitespace-nowrap border-b border-line px-4 py-2.5 text-xs font-medium text-ink-soft", c.align === "right" && "text-right")}
                  >
                    {c.sortable ? (
                      <button type="button" onClick={() => onSort(c.key)} className="inline-flex items-center gap-1 hover:text-ink">
                        {c.header}
                        {active && (sort.dir === "asc" ? <ArrowUp className="h-3 w-3" aria-hidden /> : <ArrowDown className="h-3 w-3" aria-hidden />)}
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                );
              })}
              {rowActions && <th scope="col" className="w-px border-b border-line px-4 py-2.5 text-right text-xs font-medium text-ink-soft">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {loading && rows.length === 0
              ? Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i} aria-hidden>
                    {columns.map((c) => (
                      <td key={c.key} className="border-b border-line px-4 py-3">
                        <div className="h-3 w-3/4 animate-pulse rounded bg-gray-100" />
                      </td>
                    ))}
                    {rowActions && <td className="border-b border-line px-4 py-3" />}
                  </tr>
                ))
              : rows.map((row) => (
                  <tr key={rowKey(row)} className={cn("hover:bg-gray-50", loading && "opacity-60")}>
                    {columns.map((c) => (
                      <td key={c.key} className={cn("border-b border-line px-4 py-2.5", c.align === "right" && "text-right tabular-nums")}>
                        {c.render ? c.render(row) : String((row as Record<string, unknown>)[c.key] ?? "")}
                      </td>
                    ))}
                    {rowActions && <td className="whitespace-nowrap border-b border-line px-4 py-1.5 text-right">{rowActions(row)}</td>}
                  </tr>
                ))}
          </tbody>
        </table>

        {!loading && rows.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
            <Inbox className="h-8 w-8 text-ink-faint" aria-hidden />
            <p className="text-sm font-medium">{empty.title}</p>
            {empty.hint && <p className="max-w-sm text-xs text-ink-soft">{empty.hint}</p>}
            {empty.action}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-line px-4 py-2 text-xs text-ink-soft">
        <span>{total === 0 ? "No records" : `Showing ${from}–${to} of ${total}`}</span>
        <div className="flex items-center gap-2">
          <Button variant="secondary" className="h-7 px-2" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span>
            Page {page} of {pages}
          </span>
          <Button variant="secondary" className="h-7 px-2" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}
