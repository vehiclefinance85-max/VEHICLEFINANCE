import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import { ShieldCheck } from "lucide-react";
import type { TwoFactorSetup, TwoFactorStatus } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { ApiError, api } from "@/lib/api";
import { dateTime } from "@/modules/administration/labels";

type Step =
  | { kind: "idle" }
  | { kind: "password" }
  | { kind: "scan"; setup: TwoFactorSetup; qr: string }
  | { kind: "codes"; codes: string[]; intro: string }
  | { kind: "confirm"; action: "disable" | "backup-codes" };

export function TwoFactorPanel() {
  const { refresh } = useAuth();
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => { api<TwoFactorStatus>("/auth/2fa").then(setStatus).catch(() => setError("Could not load two-step verification.")); }, []);
  useEffect(load, [load]);

  const reset = (): void => { setPassword(""); setCode(""); setError(null); };
  const run = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof ApiError ? e.message : "Could not reach the server."); } finally { setBusy(false); }
  };

  const start = (): Promise<void> => run(async () => {
    const setup = await api<TwoFactorSetup>("/auth/2fa/setup", { body: { password } });
    const qr = await QRCode.toDataURL(setup.otpauthUri, { margin: 1, width: 192 });
    reset(); setStep({ kind: "scan", setup, qr });
  });
  const enable = (): Promise<void> => run(async () => {
    const r = await api<{ backupCodes: string[] }>("/auth/2fa/enable", { body: { code } });
    reset(); setNotice(null); setStep({ kind: "codes", codes: r.backupCodes, intro: "Two-step verification is on. Save these backup codes now; each works once if you lose your phone." });
    load(); await refresh();
  });
  const confirm = (action: "disable" | "backup-codes"): Promise<void> => run(async () => {
    if (action === "disable") {
      await api("/auth/2fa/disable", { body: { password, code } });
      reset(); setStep({ kind: "idle" }); setNotice("Two-step verification is off."); load(); await refresh();
    } else {
      const r = await api<{ backupCodes: string[] }>("/auth/2fa/backup-codes", { body: { password, code } });
      reset(); setStep({ kind: "codes", codes: r.backupCodes, intro: "New backup codes. The old ones no longer work." }); load();
    }
  });

  const copy = (codes: string[]): void => { void navigator.clipboard?.writeText(codes.join("\n")).then(() => setNotice("Copied to the clipboard.")).catch(() => undefined); };
  const save = (codes: string[]): void => {
    const url = URL.createObjectURL(new Blob([`Vehicle Finance ERP backup codes\n\n${codes.join("\n")}\n\nEach code works once.\n`], { type: "text/plain" }));
    const a = document.createElement("a"); a.href = url; a.download = "backup-codes.txt"; a.click(); URL.revokeObjectURL(url);
  };

  if (!status) return null;
  return (
    <Section title="Two-step verification" description="Signing in also asks for a code from an authenticator app on your phone, so a stolen password alone is not enough."
      actions={status.enabled ? <span className="inline-flex items-center gap-1 text-xs text-ok"><ShieldCheck className="h-4 w-4" aria-hidden /> On</span> : <span className="text-xs text-ink-faint">Off</span>}>
      <div data-testid="two-factor">
        {notice && <p role="status" className="mb-3 rounded bg-ok-bg px-3 py-2 text-xs text-ok">{notice}</p>}
        {error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{error}</p>}

        {step.kind === "idle" && !status.enabled && <Button variant="secondary" className="h-8 text-xs" onClick={() => { reset(); setNotice(null); setStep({ kind: "password" }); }}>Set up two-step verification</Button>}
        {step.kind === "idle" && status.enabled && (
          <div className="space-y-3 text-[13px]">
            <p>Turned on {dateTime(status.enabledAt)}. {status.backupCodesRemaining} backup code{status.backupCodesRemaining === 1 ? "" : "s"} left{status.backupCodesRemaining <= 2 ? " — get new ones soon" : ""}.</p>
            <div className="flex gap-2">
              <Button variant="secondary" className="h-8 text-xs" onClick={() => { reset(); setNotice(null); setStep({ kind: "confirm", action: "backup-codes" }); }}>New backup codes</Button>
              <Button variant="secondary" className="h-8 text-xs" onClick={() => { reset(); setNotice(null); setStep({ kind: "confirm", action: "disable" }); }}>Turn off</Button>
            </div>
          </div>
        )}

        {step.kind === "password" && (
          <form className="max-w-sm space-y-3" onSubmit={(e) => { e.preventDefault(); void start(); }}>
            <p className="text-[13px]">Confirm your password to begin.</p>
            <Field label="Password" type="password" autoComplete="current-password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} />
            <div className="flex gap-2"><Button type="submit" loading={busy}>Continue</Button><Button type="button" variant="secondary" onClick={() => { reset(); setStep({ kind: "idle" }); }}>Cancel</Button></div>
          </form>
        )}

        {step.kind === "scan" && (
          <form className="grid max-w-2xl gap-5 md:grid-cols-[200px_1fr]" onSubmit={(e) => { e.preventDefault(); void enable(); }}>
            <img src={step.qr} alt="QR code for your authenticator app" width={192} height={192} className="rounded border border-line" />
            <div className="space-y-3 text-[13px]">
              <p>Scan this with an authenticator app (Google Authenticator, Microsoft Authenticator, Authy or similar), then enter the 6-digit code it shows.</p>
              <p className="text-xs text-ink-faint">Cannot scan? Enter this key by hand: <code data-testid="manual-key" className="select-all rounded bg-gray-100 px-1.5 py-0.5 text-ink">{step.setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code></p>
              <Field label="Code from the app" inputMode="numeric" autoComplete="one-time-code" autoFocus required maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
              <div className="flex gap-2"><Button type="submit" loading={busy}>Turn on</Button><Button type="button" variant="secondary" onClick={() => { reset(); setStep({ kind: "idle" }); }}>Cancel</Button></div>
            </div>
          </form>
        )}

        {step.kind === "codes" && (
          <div className="max-w-md space-y-3 text-[13px]" data-testid="backup-codes">
            <p>{step.intro}</p>
            <ul className="grid grid-cols-2 gap-x-6 gap-y-1 rounded border border-line bg-gray-50 p-3 font-mono text-[13px]">{step.codes.map((c) => <li key={c}>{c}</li>)}</ul>
            <p className="text-xs text-ink-faint">They will not be shown again.</p>
            <div className="flex gap-2">
              <Button variant="secondary" className="h-8 text-xs" onClick={() => copy(step.codes)}>Copy</Button>
              <Button variant="secondary" className="h-8 text-xs" onClick={() => save(step.codes)}>Download</Button>
              <Button className="h-8 text-xs" onClick={() => { setStep({ kind: "idle" }); setNotice(null); }}>I have saved them</Button>
            </div>
          </div>
        )}

        {step.kind === "confirm" && (
          <form className="max-w-sm space-y-3" onSubmit={(e) => { e.preventDefault(); void confirm(step.action); }}>
            <p className="text-[13px]">{step.action === "disable" ? "Enter your password and a current code to turn two-step verification off." : "Enter your password and a current code to get new backup codes."}</p>
            <Field label="Password" type="password" autoComplete="current-password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} />
            <Field label="Code (or a backup code)" autoComplete="one-time-code" required maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} />
            <div className="flex gap-2"><Button type="submit" loading={busy}>{step.action === "disable" ? "Turn off" : "Get new codes"}</Button><Button type="button" variant="secondary" onClick={() => { reset(); setStep({ kind: "idle" }); }}>Cancel</Button></div>
          </form>
        )}
      </div>
    </Section>
  );
}
