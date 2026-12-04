import { z } from "zod";
import { ROLES } from "./rbac.js";

export const loginSchema = z.object({
  username: z.string().trim().min(3, "Enter your username").max(50),
  password: z.string().min(1, "Enter your password").max(200),
});
export type LoginInput = z.infer<typeof loginSchema>;

/** Second step of sign-in: the challenge from the password step plus a 6-digit code or a backup code. */
export const twoFactorLoginSchema = z.object({
  challenge: z.string().min(20).max(200),
  code: z.string().trim().min(6, "Enter the code").max(20),
});
export const twoFactorCodeSchema = z.object({ code: z.string().trim().min(6, "Enter the code").max(20) });
/** Disabling or re-issuing needs the password and a current code, so a borrowed session is not enough. */
export const twoFactorConfirmSchema = z.object({ password: z.string().min(1, "Enter your password").max(200), code: z.string().trim().min(6, "Enter the code").max(20) });
export const twoFactorSetupSchema = z.object({ password: z.string().min(1, "Enter your password").max(200) });

export type LoginResponse = { user: SessionUser } | { twoFactorRequired: true; challenge: string };
export interface TwoFactorStatus { enabled: boolean; enabledAt: string | null; backupCodesRemaining: number }
export interface TwoFactorSetup { secret: string; otpauthUri: string }

export const passwordSchema = z
  .string()
  .min(10, "Use at least 10 characters")
  .max(128)
  .regex(/[a-z]/, "Include a lowercase letter")
  .regex(/[A-Z]/, "Include an uppercase letter")
  .regex(/[0-9]/, "Include a number");

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Enter your current password"),
    newPassword: passwordSchema,
    confirmPassword: z.string(),
  })
  .refine((v) => v.newPassword === v.confirmPassword, {
    path: ["confirmPassword"],
    message: "Passwords do not match",
  });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3)
    .max(50)
    .regex(/^[a-z0-9._-]+$/i, "Letters, numbers, dot, dash and underscore only"),
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().email().optional().or(z.literal("")),
  role: z.enum(ROLES),
  password: passwordSchema,
  branchIds: z.array(z.string().uuid()).max(100).default([]),
});
export type CreateUserInput = z.infer<typeof createUserSchema>;

export interface SessionUser {
  id: string;
  username: string;
  fullName: string;
  role: (typeof ROLES)[number];
  branches: { id: string; name: string }[];
  mustChangePassword: boolean;
  twoFactorEnabled: boolean;
}
