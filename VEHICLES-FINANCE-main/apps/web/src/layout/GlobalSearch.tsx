import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Search } from "lucide-react";
import { SEARCH_MIN_LENGTH, type SearchHit, type SearchResults } from "@vfe/shared";
import { api } from "@/lib/api";
import { useAuth } from "@/auth/AuthContext";

export function GlobalSearch() {
  const { branchId, user } = useAuth();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [res, setRes] = useState<SearchResults | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  const flat: SearchHit[] = useMemo(() => res?.groups.flatMap((g) => g.hits) ?? [], [res]);

  // Ctrl/Cmd+K or "/" focuses the box from anywhere (except while typing in another field).
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement)?.tagName ?? "") || (e.target as HTMLElement)?.isContentEditable;
      if ((e.key === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing)) { e.preventDefault(); input.current?.focus(); setOpen(true); }
    };
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("keydown", key); document.addEventListener("mousedown", away);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("mousedown", away); };
  }, []);

  useEffect(() => {
    const term = q.trim();
    if (term.length < SEARCH_MIN_LENGTH || !branchId || user?.mustChangePassword) { setRes(null); setErr(null); setBusy(false); return; }
    const mine = ++seq.current;
    setBusy(true);
    const t = setTimeout(() => {
      api<SearchResults>(`/search?q=${encodeURIComponent(term)}`)
        .then((r) => { if (mine === seq.current) { setRes(r); setErr(null); setActive(0); } })
        .catch((e: Error) => { if (mine === seq.current) { setRes(null); setErr(e.message); } })
        .finally(() => { if (mine === seq.current) setBusy(false); });
    }, 250);
    return () => clearTimeout(t);
  }, [q, branchId, user?.mustChangePassword]);

  const go = (h: SearchHit) => { setOpen(false); setQ(""); setRes(null); input.current?.blur(); navigate(h.href); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { setOpen(false); input.current?.blur(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, flat.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter" && flat[active]) { e.preventDefault(); go(flat[active]!); }
  };

  const term = q.trim();
  let idx = -1;
  return (
    <div ref={box} className="relative mr-auto w-full min-w-0 max-w-md">
      <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-ink-faint" aria-hidden />
      <input
        ref={input} type="text" value={q} role="searchbox" aria-controls="global-search-results" autoComplete="off" aria-label="Search"
        placeholder="Search customers, vehicles, accounts, receipts…  ( / )"
        className="h-8 w-full rounded border border-line bg-gray-50 pl-8 pr-3 text-xs text-ink placeholder:text-ink-faint focus:border-navy-600 focus:bg-white focus:outline-none"
        onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKey}
      />
      {open && term.length >= SEARCH_MIN_LENGTH && (
        <div id="global-search-results" data-testid="search-results" role="listbox" className="absolute left-0 right-0 z-30 mt-1 max-h-[26rem] overflow-auto rounded border border-line bg-white py-1 shadow-md">
          {err && <p className="px-3 py-2 text-xs text-red-700">{err}</p>}
          {!err && busy && !res && <p className="px-3 py-2 text-xs text-ink-faint">Searching…</p>}
          {!err && res && res.groups.length === 0 && !busy && <p className="px-3 py-2 text-xs text-ink-faint">Nothing found for “{res.query}”.</p>}
          {!err && res?.groups.map((g) => (
            <div key={g.group}>
              <p className="px-3 pb-0.5 pt-2 text-[11px] font-medium uppercase tracking-wide text-ink-faint">{g.label}</p>
              {g.hits.map((h) => {
                idx += 1; const mine = idx;
                return (
                  <button key={h.id} role="option" aria-selected={mine === active} type="button" onMouseEnter={() => setActive(mine)} onClick={() => go(h)}
                    className={`block w-full px-3 py-1.5 text-left ${mine === active ? "bg-gray-100" : ""}`}>
                    <span className="block text-xs font-medium text-ink">{h.title}</span>
                    <span className="block truncate text-[11px] text-ink-soft">{h.subtitle}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
