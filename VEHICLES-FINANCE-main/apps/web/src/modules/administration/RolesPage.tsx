import { Check } from "lucide-react";
import { MODULES, ROLES, ROLE_LABELS, hasPermission, type Permission } from "@vfe/shared";
import { PageHeader } from "@/components/PageHeader";

const ACTIONS = ["view", "create", "edit", "delete", "export"] as const;
const MODULE_LABELS: Record<string, string> = {
  dashboard: "Dashboard", master: "Master", customers: "Customers", vehicles: "Vehicles", finance: "Finance", transactions: "Transactions",
  collections: "Collections", accounting: "Accounting", reports: "Reports", administration: "Administration", settings: "Settings",
};

/** Read-only: permissions are defined in code and enforced by the server, so changing them is a deployment, not a form. */
export function RolesPage() {
  return (
    <div>
      <PageHeader title="Roles and Permissions" description="What each role can do in each module. These permissions are enforced on the server for every request; hiding a menu item is only a convenience. Administrators can work in every branch; other roles only in the branches they are assigned." />
      <div className="space-y-4">
        {ROLES.map((role) => (
          <section key={role} className="rounded border border-line bg-white" aria-labelledby={`role-${role}`}>
            <h2 id={`role-${role}`} className="border-b border-line px-4 py-2.5 text-sm font-semibold">{ROLE_LABELS[role]}</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="text-left text-ink-faint"><th className="px-4 py-2 font-medium">Module</th>{ACTIONS.map((a) => <th key={a} className="px-3 py-2 text-center font-medium capitalize">{a}</th>)}</tr></thead>
                <tbody>
                  {MODULES.map((m) => {
                    const cells = ACTIONS.map((a) => hasPermission(role, `${m}:${a}` as Permission));
                    if (!cells.some(Boolean)) return null;
                    return (
                      <tr key={m} className="border-t border-line/60">
                        <td className="px-4 py-1.5">{MODULE_LABELS[m] ?? m}</td>
                        {cells.map((on, i) => <td key={ACTIONS[i]} className="px-3 py-1.5 text-center">{on ? <Check className="mx-auto h-3.5 w-3.5 text-ok" aria-label="Allowed" /> : <span aria-label="Not allowed" className="text-ink-faint">·</span>}</td>)}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
