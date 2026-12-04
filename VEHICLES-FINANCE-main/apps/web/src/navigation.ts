import {
  BarChart3,
  Banknote,
  BookOpen,
  Car,
  Database,
  HandCoins,
  LayoutDashboard,
  Settings,
  ShieldCheck,
  Users,
  WalletCards,
  type LucideIcon,
} from "lucide-react";
import type { Module } from "@vfe/shared";

export interface NavChild {
  label: string;
  to: string;
  /** Overrides the parent's module when this page is guarded by a different permission. */
  module?: Module;
}
export interface NavItem {
  label: string;
  module: Module;
  icon: LucideIcon;
  to: string;
  description: string;
  children?: NavChild[];
}

export const NAV: NavItem[] = [
  { label: "Dashboard", module: "dashboard", icon: LayoutDashboard, to: "/dashboard", description: "Business position at a glance." },
  {
    label: "Master Management",
    module: "master",
    icon: Database,
    to: "/master",
    description: "Lines, book numbers, groups, dealers, branches and other reference data.",
    children: [
      { label: "Lines", to: "/master/lines" },
      { label: "Book Numbers", to: "/master/book-numbers" },
      { label: "Groups", to: "/master/groups" },
      { label: "Dealers", to: "/master/dealers" },
      { label: "Branches", to: "/master/branches", module: "administration" },
      { label: "Messages", to: "/master/messages" },
      { label: "Narrations", to: "/master/narrations" },
    ],
  },
  {
    label: "Customer Management",
    module: "customers",
    icon: Users,
    to: "/customers",
    description: "Create and maintain customers, guarantors and KYC records.",
  },
  {
    label: "Vehicle Management",
    module: "vehicles",
    icon: Car,
    to: "/vehicles",
    description: "Register vehicles and track insurance expiry.",
  },
  {
    label: "Finance Management",
    module: "finance",
    icon: HandCoins,
    to: "/finance",
    description: "Create finance accounts, generate installment schedules and manage recovery.",
    children: [
      { label: "Finance Accounts", to: "/finance/accounts" },
      { label: "Vehicle Seizing", to: "/finance/recovery" },
    ],
  },
  {
    label: "Transactions",
    module: "transactions",
    icon: WalletCards,
    to: "/transactions",
    description: "Receipts, vouchers, uploaded documents and letters.",
    children: [
      { label: "Receipts", to: "/transactions/receipts" },
      { label: "Vouchers", to: "/transactions/vouchers", module: "accounting" },
      { label: "Documents", to: "/transactions/documents", module: "customers" },
      { label: "Letters", to: "/transactions/letters", module: "finance" },
    ],
  },
  {
    label: "Collections",
    module: "collections",
    icon: Banknote,
    to: "/collections",
    description: "Today's, pending and overdue collections.",
    children: [
      { label: "Due List", to: "/collections/due" },
      { label: "Demand and Collection", to: "/collections/demand" },
      { label: "Agent Performance", to: "/collections/agents" },
    ],
  },
  { label: "Reports", module: "reports", icon: BarChart3, to: "/reports", description: "Operational and financial reports." },
  {
    label: "Accounting",
    module: "accounting",
    icon: BookOpen,
    to: "/accounting",
    description: "Ledgers, books, statements, opening balances and year-end closing.",
    children: [
      { label: "Account Master", to: "/accounting/accounts" },
      { label: "Day Book", to: "/accounting/day-book" },
      { label: "Cash Book", to: "/accounting/cash-book" },
      { label: "Bank Book", to: "/accounting/bank-book" },
      { label: "General Ledger", to: "/accounting/ledger" },
      { label: "Trial Balance", to: "/accounting/trial-balance" },
      { label: "Profit and Loss", to: "/accounting/profit-loss" },
      { label: "Balance Sheet", to: "/accounting/balance-sheet" },
      { label: "Customer Ledger", to: "/accounting/customer-ledger" },
      { label: "Outstanding Balances", to: "/accounting/outstanding" },
      { label: "Account Closure", to: "/accounting/closures" },
      { label: "Opening Balances", to: "/accounting/opening-balances" },
      { label: "Year-end Closing", to: "/accounting/year-end" },
    ],
  },
  {
    label: "Administration",
    module: "administration",
    icon: ShieldCheck,
    to: "/administration",
    description: "Users, roles and branch access.",
    children: [
      { label: "Users", to: "/administration/users" },
      { label: "Audit Log", to: "/administration/audit" },
      { label: "Roles and Permissions", to: "/administration/roles" },
    ],
  },
  { label: "Settings", module: "settings", icon: Settings, to: "/settings", description: "Company and system configuration." },
];

export const routeTitle = (pathname: string): { title: string; trail: string[] } => {
  if (pathname === "/account") return { title: "Account settings", trail: ["Account"] };
  if (pathname === "/account/password") return { title: "Change Password", trail: ["Account"] };
  for (const item of NAV) {
    const child = item.children?.find((c) => pathname.startsWith(c.to));
    if (child) return { title: child.label, trail: [item.label] };
    if (pathname.startsWith(item.to)) return { title: item.label, trail: [] };
  }
  return { title: "Not found", trail: [] };
};
