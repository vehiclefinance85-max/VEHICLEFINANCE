import { useState } from "react";
import { Link, Navigate, Outlet, useLocation } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { useAuth } from "@/auth/AuthContext";
import { NAV, routeTitle } from "@/navigation";
import type { Permission } from "@vfe/shared";
import { Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";

export function AppShell() {
  const { user, loading, can } = useAuth();
  const { pathname } = useLocation();
  const [collapsed, setCollapsed] = useState(false);

  if (loading) return <div className="flex h-full items-center justify-center text-ink-faint">Loading…</div>;
  if (!user) return <Navigate to="/login" replace />;
  if (user.mustChangePassword && pathname !== "/account/password") return <Navigate to="/account/password" replace />;

  const { trail } = routeTitle(pathname);
  // A page of a module the role cannot view is not rendered at all. The server refuses the data too; this just says so plainly.
  const section = NAV.find((n) => pathname === n.to || pathname.startsWith(`${n.to}/`));
  const blocked = !!section && !can(`${section.module}:view` as Permission);

  return (
    <div className="flex h-full">
      <Sidebar collapsed={collapsed} onToggle={() => setCollapsed((v) => !v)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar />
        <main className="flex-1 overflow-y-auto p-6">
          <nav aria-label="Breadcrumb" className="mb-3 flex items-center gap-1 text-xs text-ink-faint">
            <Link to="/dashboard" className="hover:text-ink">
              Home
            </Link>
            {trail.map((t) => (
              <span key={t} className="flex items-center gap-1">
                <ChevronRight className="h-3 w-3" aria-hidden />
                {t}
              </span>
            ))}
          </nav>
          {blocked ? (
            <div role="alert" className="rounded border border-line bg-white p-8 text-center">
              <h1 className="text-lg font-semibold">You do not have access to this page</h1>
              <p className="mt-1 text-sm text-ink-soft">Your role does not include {section!.label}. Ask an administrator if you need it.</p>
              <Link to="/dashboard" className="mt-3 inline-block text-sm text-navy-700 hover:underline">Go to the dashboard</Link>
            </div>
          ) : (
            <Outlet />
          )}
        </main>
      </div>
    </div>
  );
}
