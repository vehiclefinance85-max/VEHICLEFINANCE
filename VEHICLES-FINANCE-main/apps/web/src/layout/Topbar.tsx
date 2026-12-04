import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Building2, CalendarRange, ChevronDown, KeyRound, LogOut, UserCircle2 } from "lucide-react";
import { ROLE_LABELS } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { useFinancialYear } from "@/lib/financialYear";
import { GlobalSearch } from "./GlobalSearch";
import { NotificationsBell } from "./NotificationsBell";

const selectClass = "h-8 rounded border border-line bg-white pl-8 pr-6 text-xs text-ink hover:border-gray-300";

export function Topbar() {
  const { user, branchId, selectBranch, logout } = useAuth();
  const { fy, options, select } = useFinancialYear();
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setMenu(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [menu]);

  if (!user) return null;

  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-white px-5">
      <GlobalSearch />
      <NotificationsBell />
      <div className="relative">
        <Building2 className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-ink-faint" aria-hidden />
        <select
          aria-label="Branch"
          className={selectClass}
          value={branchId ?? ""}
          onChange={(e) => selectBranch(e.target.value)}
          disabled={user.branches.length === 0}
        >
          {user.branches.length === 0 && <option value="">No branch assigned</option>}
          {user.branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </div>

      <div className="relative">
        <CalendarRange className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-ink-faint" aria-hidden />
        <select aria-label="Financial year" className={selectClass} value={fy.startYear} onChange={(e) => select(Number(e.target.value))}>
          {options.map((o) => (
            <option key={o.startYear} value={o.startYear}>
              FY {o.label}
            </option>
          ))}
        </select>
      </div>

      <div className="relative" ref={ref}>
        <button
          type="button"
          onClick={() => setMenu((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={menu}
          className="flex h-8 items-center gap-2 rounded px-2 hover:bg-gray-100"
        >
          <UserCircle2 className="h-5 w-5 text-ink-soft" aria-hidden />
          <span className="text-left leading-tight">
            <span className="block text-xs font-medium">{user.fullName}</span>
            <span className="block text-[11px] text-ink-faint">{ROLE_LABELS[user.role]}</span>
          </span>
          <ChevronDown className="h-3.5 w-3.5 text-ink-faint" aria-hidden />
        </button>
        {menu && (
          <div role="menu" className="absolute right-0 z-20 mt-1 w-52 rounded border border-line bg-white py-1 shadow-md">
            <button
              role="menuitem"
              type="button"
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-gray-50"
              onClick={() => {
                setMenu(false);
                navigate("/account");
              }}
            >
              <UserCircle2 className="h-4 w-4 text-ink-faint" /> Account settings
            </button>
            <button
              role="menuitem"
              type="button"
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-gray-50"
              onClick={() => {
                setMenu(false);
                navigate("/account/password");
              }}
            >
              <KeyRound className="h-4 w-4 text-ink-faint" /> Change password
            </button>
            <button
              role="menuitem"
              type="button"
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-gray-50"
              onClick={() => void logout().then(() => navigate("/login"))}
            >
              <LogOut className="h-4 w-4 text-ink-faint" /> Sign out
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
