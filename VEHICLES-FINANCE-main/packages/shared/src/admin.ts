import { z } from "zod";
import { passwordSchema } from "./auth.js";
import { ROLES, type Role } from "./rbac.js";

export const updateUserSchema = z.object({
  fullName: z.string().trim().min(2, "Enter the full name").max(100),
  email: z.string().trim().email("Enter a valid email").max(120).optional().or(z.literal("")),
  role: z.enum(ROLES),
  branchIds: z.array(z.string().uuid()).max(100),
});
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const resetPasswordSchema = z.object({ password: passwordSchema });

export const companySettingsSchema = z.object({
  companyName: z.string().trim().max(100),
  address: z.string().trim().max(300),
  phone: z.string().trim().max(30),
  email: z.string().trim().email("Enter a valid email").max(120).or(z.literal("")),
  receiptFooter: z.string().trim().max(200),
});
export type CompanySettings = z.infer<typeof companySettingsSchema>;

export interface AdminUserRow {
  twoFactorEnabled: boolean;
  id: string;
  username: string;
  fullName: string;
  email: string | null;
  role: Role;
  isActive: boolean;
  mustChangePassword: boolean;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  branches: { id: string; name: string }[];
  activeSessions: number;
}

export interface SessionRow {
  id: string;
  createdAt: string;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
}

export interface AuditRow {
  id: number;
  at: string;
  userId: string | null;
  userName: string | null;
  branchId: string | null;
  branchName: string | null;
  action: string;
  entity: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
}

export interface SystemInfo {
  appVersion: string;
  nodeVersion: string;
  uptimeSeconds: number;
  database: { version: string; sizeBytes: number; migrations: number; latestMigration: string | null };
  sessionHours: number;
  counts: { users: number; activeUsers: number; branches: number; customers: number; financeAccounts: number; receipts: number; vouchers: number; auditEntries: number };
  lastAuditAt: string | null;
}
