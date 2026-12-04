import type { Paise } from "./finance.js";

/**
 * One branch's position. Each block is present only when the signed-in role may view the module it comes from,
 * so a role never receives figures it could not open elsewhere.
 */
export interface DashboardData {
  asOf: string;
  portfolio?: {
    activeAccounts: number;
    pendingAccounts: number;
    defaultedAccounts: number;
    seizedAccounts: number;
    financed: Paise;
    outstanding: Paise;
  };
  collections?: {
    collectedToday: Paise;
    receiptsToday: number;
    collectedMonth: Paise;
    dueToday: Paise;
    overdue: Paise;
    overdueAccounts: number;
    /** Collections across the chosen range, oldest first: one bar per day, or per month when the range is longer than 62 days. */
    trend: { date: string; amount: Paise }[];
    trendBy: "day" | "month";
    /** Next installments falling due in the coming 7 days. */
    upcoming: { accountId: string; accountNo: string; customerName: string; dueDate: string; remaining: Paise }[];
    topOverdue: { accountId: string; accountNo: string; customerName: string; overdue: Paise; oldestDays: number }[];
    recentReceipts: { id: string; receiptNo: string; receiptDate: string; customerName: string; amount: Paise; paymentMode: string }[];
  };
  /** Figures for the chosen date range; each part is present only if the role may view that module. */
  period: {
    from: string;
    to: string;
    collected?: Paise;
    receipts?: number;
    disbursed?: Paise;
    disbursedAccounts?: number;
    newCustomers?: number;
  };
  customers?: { total: number };
  vehicles?: { total: number; insuranceExpired: number; insuranceDueSoon: number };
  recovery?: { open: number; seized: number };
}
