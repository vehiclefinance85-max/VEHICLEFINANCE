import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useNavigate } from "react-router-dom";
import { changePasswordSchema, type ChangePasswordInput } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { PageHeader } from "@/components/PageHeader";
import { ApiError, api } from "@/lib/api";

export function ChangePasswordPage() {
  const { user, refresh } = useAuth();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ChangePasswordInput>({ resolver: zodResolver(changePasswordSchema) });

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      await api("/auth/change-password", { body: values });
      await refresh();
      navigate("/dashboard", { replace: true });
    } catch (e) {
      setServerError(e instanceof ApiError ? e.message : "Could not change the password. Please try again.");
    }
  });

  return (
    <div className="max-w-md">
      <PageHeader
        title="Change Password"
        description={
          user?.mustChangePassword
            ? "Your administrator requires you to set a new password before continuing."
            : "Choose a new password. You will be signed out of other devices."
        }
      />
      <form onSubmit={onSubmit} noValidate className="space-y-4 rounded border border-line bg-white p-6">
        {serverError && (
          <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">
            {serverError}
          </p>
        )}
        <Field
          label="Current password"
          type="password"
          autoComplete="current-password"
          required
          error={errors.currentPassword?.message}
          {...register("currentPassword")}
        />
        <Field
          label="New password"
          type="password"
          autoComplete="new-password"
          required
          hint="At least 10 characters, with upper-case, lower-case and a number."
          error={errors.newPassword?.message}
          {...register("newPassword")}
        />
        <Field
          label="Confirm new password"
          type="password"
          autoComplete="new-password"
          required
          error={errors.confirmPassword?.message}
          {...register("confirmPassword")}
        />
        <Button type="submit" loading={isSubmitting}>
          Update password
        </Button>
      </form>
    </div>
  );
}
