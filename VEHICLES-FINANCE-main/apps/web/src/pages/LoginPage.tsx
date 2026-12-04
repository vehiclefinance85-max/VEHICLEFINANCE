import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Navigate, useNavigate } from "react-router-dom";
import { Landmark } from "lucide-react";
import { loginSchema, type LoginInput } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { ApiError } from "@/lib/api";

export function LoginPage() {
  const { user, login, verifyCode } = useAuth();
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginInput>({ resolver: zodResolver(loginSchema) });

  if (user) return <Navigate to="/dashboard" replace />;

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      const next = await login(values.username, values.password);
      if (next) { setChallenge(next.challenge); setCode(""); return; }
      navigate("/dashboard", { replace: true });
    } catch (e) {
      setServerError(e instanceof ApiError ? e.message : "Could not reach the server. Check your connection.");
    }
  });

  const onCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setServerError(null); setVerifying(true);
    try { await verifyCode(challenge!, code); navigate("/dashboard", { replace: true }); }
    catch (err) {
      const msg = err instanceof ApiError ? err.message : "Could not reach the server. Check your connection.";
      setServerError(msg);
      if (err instanceof ApiError && /expired/i.test(msg)) setChallenge(null);   // start again from the password
    } finally { setVerifying(false); }
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-canvas px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-2 text-navy-800">
          <Landmark className="h-6 w-6" aria-hidden />
          <h1 className="text-lg font-semibold">Vehicle Finance ERP</h1>
        </div>
        {challenge ? (
          <form onSubmit={onCode} noValidate className="space-y-4 rounded border border-line bg-white p-6" data-testid="code-step">
            <div>
              <h2 className="text-base font-semibold">Two-step verification</h2>
              <p className="mt-0.5 text-xs text-ink-faint">Enter the 6-digit code from your authenticator app, or one of your backup codes.</p>
            </div>
            {serverError && <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{serverError}</p>}
            <Field label="Code" autoComplete="one-time-code" inputMode="text" autoFocus required value={code} onChange={(e) => setCode(e.target.value)} maxLength={20} />
            <Button type="submit" className="w-full" loading={verifying}>Verify and sign in</Button>
            <button type="button" className="w-full text-center text-xs text-navy-700 hover:underline" onClick={() => { setChallenge(null); setServerError(null); }}>Back to sign in</button>
          </form>
        ) : (
        <form onSubmit={onSubmit} noValidate className="space-y-4 rounded border border-line bg-white p-6">
          <div>
            <h2 className="text-base font-semibold">Sign in</h2>
            <p className="mt-0.5 text-xs text-ink-faint">Use the username issued by your administrator.</p>
          </div>
          {serverError && (
            <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">
              {serverError}
            </p>
          )}
          <Field label="Username" autoComplete="username" autoFocus required error={errors.username?.message} {...register("username")} />
          <Field
            label="Password"
            type="password"
            autoComplete="current-password"
            required
            error={errors.password?.message}
            {...register("password")}
          />
          <Button type="submit" className="w-full" loading={isSubmitting}>
            Sign in
          </Button>
        </form>
        )}
      </div>
    </div>
  );
}
