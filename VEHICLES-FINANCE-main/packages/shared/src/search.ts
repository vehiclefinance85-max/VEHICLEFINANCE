/* Global search and notifications: shapes shared by the API and the top bar. */

export const SEARCH_GROUPS = ["customers", "vehicles", "accounts", "receipts", "vouchers", "recovery"] as const;
export type SearchGroup = (typeof SEARCH_GROUPS)[number];
export const SEARCH_GROUP_LABELS: Record<SearchGroup, string> = {
  customers: "Customers", vehicles: "Vehicles", accounts: "Finance accounts", receipts: "Receipts", vouchers: "Vouchers", recovery: "Recovery cases",
};
export const SEARCH_MIN_LENGTH = 2;

export interface SearchHit { id: string; title: string; subtitle: string; href: string }
export interface SearchResults { query: string; groups: { group: SearchGroup; label: string; hits: SearchHit[] }[] }

export type NotificationSeverity = "high" | "medium" | "info";
export interface AppNotification {
  key: string;
  severity: NotificationSeverity;
  title: string;
  detail: string;
  href: string;
  count: number;
}
export interface NotificationsResponse { asOf: string; total: number; items: AppNotification[] }
