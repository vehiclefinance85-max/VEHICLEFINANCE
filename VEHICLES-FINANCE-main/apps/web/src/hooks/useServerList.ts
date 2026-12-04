import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/auth/AuthContext";
import { ApiError, api } from "@/lib/api";

export const PAGE_SIZE = 25;

interface Sort {
  key: string;
  dir: "asc" | "desc";
}

/** Search, status filter, sorting and server-side paging for a list endpoint that returns { rows, total }. */
export function useServerList<T>(path: string, defaultSort: Sort, filters: Record<string, string> = {}) {
  const { branchId } = useAuth();
  const [rows, setRows] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [status, setStatusState] = useState("");
  const [sort, setSort] = useState<Sort>(defaultSort);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  // Extra filters (category, insurance...) are compared by value so a new object each render does not refetch.
  const filterKey = JSON.stringify(filters);
  useEffect(() => setPage(1), [filterKey]);

  const query = useMemo(() => {
    const p = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), sort: sort.key, dir: sort.dir });
    if (debounced) p.set("search", debounced);
    if (status) p.set("status", status);
    for (const [k, v] of Object.entries(JSON.parse(filterKey) as Record<string, string>)) if (v) p.set(k, v);
    return p;
  }, [page, sort, debounced, status, filterKey]);

  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    setLoading(true);
    api<{ rows: T[]; total: number }>(`${path}?${query}`)
      .then((r) => {
        if (cancelled) return;
        setRows(r.rows);
        setTotal(r.total);
        setError(null);
      })
      .catch((e) => !cancelled && setError(e instanceof ApiError ? e.message : "Could not load records."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [path, query, reloadKey, branchId]);

  const onSort = useCallback((key: string) => {
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
    setPage(1);
  }, []);

  const setStatus = useCallback((v: string) => {
    setStatusState(v);
    setPage(1);
  }, []);

  return {
    rows,
    total,
    page,
    setPage,
    search,
    setSearch,
    status,
    setStatus,
    sort,
    onSort,
    loading,
    error,
    setError,
    reload: () => setReloadKey((n) => n + 1),
    filtered: Boolean(debounced || status || Object.values(filters).some(Boolean)),
    /** Query string without paging, for export links. */
    exportQuery: () => {
      const p = new URLSearchParams(query);
      p.delete("page");
      p.delete("pageSize");
      return p.toString();
    },
  };
}
