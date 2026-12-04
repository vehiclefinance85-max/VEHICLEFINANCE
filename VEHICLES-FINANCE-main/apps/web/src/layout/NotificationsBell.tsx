import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bell } from "lucide-react";
import type { NotificationsResponse } from "@vfe/shared";
import { api } from "@/lib/api";
import { useAuth } from "@/auth/AuthContext";

const DOT: Record<string, string> = { high: "bg-red-600", medium: "bg-amber-500", info: "bg-gray-400" };

export function NotificationsBell() {
  const { branchId, user } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<NotificationsResponse | null>(null);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    if (!branchId || user?.mustChangePassword) { setData(null); return; }
    api<NotificationsResponse>("/notifications").then(setData).catch(() => undefined);
  }, [branchId, user?.mustChangePassword]);

  useEffect(() => { load(); const t = setInterval(load, 60_000); return () => clearInterval(t); }, [load]);
  useEffect(() => {
    if (!open) return;
    load();
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open, load]);

  const total = data?.total ?? 0;
  return (
    <div className="relative" ref={ref}>
      <button type="button" aria-label={total ? `Notifications, ${total} need attention` : "Notifications"} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        className="relative flex h-8 w-8 items-center justify-center rounded hover:bg-gray-100">
        <Bell className="h-[18px] w-[18px] text-ink-soft" aria-hidden />
        {total > 0 && <span data-testid="notif-badge" className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-medium leading-none text-white">{total}</span>}
      </button>
      {open && (
        <div role="dialog" aria-label="Notifications" data-testid="notif-panel" className="absolute right-0 z-30 mt-1 w-80 rounded border border-line bg-white shadow-md">
          <p className="border-b border-line px-3 py-2 text-xs font-medium">Needs attention{data ? ` · as on ${data.asOf}` : ""}</p>
          {!data && <p className="px-3 py-3 text-xs text-ink-faint">Loading…</p>}
          {data && data.items.length === 0 && <p className="px-3 py-3 text-xs text-ink-faint">Nothing needs attention right now.</p>}
          <ul>
            {data?.items.map((n) => (
              <li key={n.key}>
                <button type="button" onClick={() => { setOpen(false); navigate(n.href); }} className="flex w-full items-start gap-2.5 px-3 py-2 text-left hover:bg-gray-50">
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[n.severity]}`} aria-hidden />
                  <span><span className="block text-xs font-medium text-ink">{n.title}</span><span className="block text-[11px] text-ink-soft">{n.detail}</span></span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
