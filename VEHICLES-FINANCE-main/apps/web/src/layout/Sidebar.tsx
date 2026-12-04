import { useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { ChevronDown, ChevronsLeft, ChevronsRight, Landmark } from "lucide-react";
import { NAV } from "@/navigation";
import { useAuth } from "@/auth/AuthContext";
import { useCompany } from "@/modules/settings/CompanyContext";
import { cn } from "@/lib/cn";

export function Sidebar({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const { can } = useAuth();
  const { displayName } = useCompany();
  const { pathname } = useLocation();
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const items = NAV.filter((n) => can(`${n.module}:view`));

  return (
    <aside
      className={cn(
        "flex shrink-0 flex-col border-r border-navy-900 bg-navy-800 text-navy-100 transition-[width] duration-150",
        collapsed ? "w-14" : "w-60",
      )}
    >
      <div className="flex h-14 items-center gap-2 border-b border-white/10 px-4">
        <Landmark className="h-5 w-5 shrink-0 text-white" aria-hidden />
        {!collapsed && <span className="truncate text-sm font-semibold text-white">{displayName}</span>}
      </div>

      <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-3" aria-label="Main">
        {items.map((item) => {
          const Icon = item.icon;
          const active = pathname.startsWith(item.to);
          const expandable = !!item.children?.length && !collapsed;
          const expanded = expandable && (open[item.to] ?? active);
          const rowClass = cn(
            "relative flex h-9 w-full items-center gap-3 rounded px-2.5 text-left text-[13px] transition-colors",
            active ? "bg-white/10 text-white" : "text-navy-100 hover:bg-white/5 hover:text-white",
          );
          const indicator = active && <span className="absolute left-0 top-1.5 h-6 w-0.5 rounded bg-white" aria-hidden />;

          return (
            <div key={item.to}>
              {expandable ? (
                <button
                  type="button"
                  className={rowClass}
                  aria-expanded={expanded}
                  onClick={() => setOpen((s) => ({ ...s, [item.to]: !expanded }))}
                >
                  {indicator}
                  <Icon className="h-4 w-4 shrink-0" aria-hidden />
                  <span className="flex-1 truncate">{item.label}</span>
                  <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", expanded && "rotate-180")} aria-hidden />
                </button>
              ) : (
                <NavLink to={item.children?.[0]?.to ?? item.to} className={rowClass} title={collapsed ? item.label : undefined}>
                  {indicator}
                  <Icon className="h-4 w-4 shrink-0" aria-hidden />
                  {!collapsed && <span className="truncate">{item.label}</span>}
                  {collapsed && <span className="sr-only">{item.label}</span>}
                </NavLink>
              )}

              {expanded && (
                <div className="ml-[22px] mt-0.5 space-y-0.5 border-l border-white/10 pl-3">
                  {item.children!.filter((c) => can(`${c.module ?? item.module}:view`)).map((c) => (
                    <NavLink
                      key={c.to}
                      to={c.to}
                      className={({ isActive }) =>
                        cn(
                          "block rounded px-2 py-1.5 text-[13px]",
                          isActive ? "bg-white/10 text-white" : "text-navy-100/80 hover:text-white",
                        )
                      }
                    >
                      {c.label}
                    </NavLink>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      <button
        type="button"
        onClick={onToggle}
        className="flex h-10 items-center gap-3 border-t border-white/10 px-4 text-xs text-navy-100 hover:bg-white/5"
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        title={collapsed ? "Expand sidebar" : undefined}
      >
        {collapsed ? <ChevronsRight className="h-4 w-4" /> : <ChevronsLeft className="h-4 w-4" />}
        {!collapsed && "Collapse"}
      </button>
    </aside>
  );
}
