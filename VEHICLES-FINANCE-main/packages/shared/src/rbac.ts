// Single source of truth for roles and permissions.
// The API enforces these; the web app only uses them to hide navigation.

export const ROLES = [
  "super_admin",
  "company_admin",
  "branch_manager",
  "accountant",
  "finance_officer",
  "collection_agent",
  "auditor",
] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  super_admin: "Super Admin",
  company_admin: "Company Admin",
  branch_manager: "Branch Manager",
  accountant: "Accountant",
  finance_officer: "Finance Officer",
  collection_agent: "Collection Agent",
  auditor: "Read-only Auditor",
};

export const MODULES = [
  "dashboard",
  "master",
  "customers",
  "vehicles",
  "finance",
  "transactions",
  "collections",
  "reports",
  "accounting",
  "administration",
  "settings",
] as const;
export type Module = (typeof MODULES)[number];

export const ACTIONS = ["view", "create", "edit", "delete", "export"] as const;
export type Action = (typeof ACTIONS)[number];

export type Permission = `${Module}:${Action}`;

const all = (m: Module): Permission[] => ACTIONS.map((a) => `${m}:${a}` as Permission);
const rw = (m: Module): Permission[] => ["view", "create", "edit", "export"].map((a) => `${m}:${a}` as Permission);
const ro = (m: Module): Permission[] => ["view", "export"].map((a) => `${m}:${a}` as Permission);

const everything: Permission[] = MODULES.flatMap(all);

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  super_admin: new Set(everything),
  company_admin: new Set(everything),
  branch_manager: new Set<Permission>([
    ...ro("dashboard"),
    ...rw("master"),
    ...rw("customers"),
    ...rw("vehicles"),
    ...rw("finance"),
    ...rw("transactions"),
    ...rw("collections"),
    ...ro("reports"),
    ...ro("accounting"),
    "administration:view",
  ]),
  accountant: new Set<Permission>([
    ...ro("dashboard"),
    "master:view",
    "customers:view",
    "vehicles:view",
    "finance:view",
    ...rw("transactions"),
    ...ro("collections"),
    ...rw("accounting"),
    ...ro("reports"),
  ]),
  finance_officer: new Set<Permission>([
    ...ro("dashboard"),
    "master:view",
    ...rw("customers"),
    ...rw("vehicles"),
    ...rw("finance"),
    "transactions:view",
    "transactions:create",
    ...ro("collections"),
    ...ro("reports"),
  ]),
  collection_agent: new Set<Permission>([
    "dashboard:view",
    "customers:view",
    "vehicles:view",
    "finance:view",
    "transactions:view",
    "transactions:create",
    "collections:view",
    "collections:create",
  ]),
  auditor: new Set<Permission>(
    MODULES.filter((m) => m !== "settings").flatMap((m) => ro(m)),
  ),
};

/**
 * Roles that may reveal a full Aadhaar/PAN/ID number. Everyone else only ever sees the masked form.
 * Every reveal is audited. Auditors are read-only but deliberately excluded: they review the audit trail instead.
 */
export const KYC_REVEAL_ROLES: ReadonlySet<Role> = new Set<Role>(["super_admin", "company_admin", "branch_manager", "finance_officer"]);

/** Roles that may see every branch without an explicit assignment. */
export const GLOBAL_BRANCH_ROLES: ReadonlySet<Role> = new Set(["super_admin", "company_admin"]);

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export function visibleModules(role: Role): Module[] {
  return MODULES.filter((m) => hasPermission(role, `${m}:view`));
}

/** Roles that may read the audit trail. Branch-limited roles see only their own branches' entries. */
export const AUDIT_VIEW_ROLES: ReadonlySet<Role> = new Set<Role>(["super_admin", "company_admin", "auditor"]);

/** Whether `actor` may change or reset an account holding `target`. Only a Super Admin may manage administrators. */
export const canManageRole = (actor: Role, target: Role): boolean => actor === "super_admin" || (actor === "company_admin" && target !== "super_admin" && target !== "company_admin");
