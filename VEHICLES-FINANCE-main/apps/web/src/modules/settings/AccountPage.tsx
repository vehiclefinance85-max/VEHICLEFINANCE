import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ROLE_LABELS, type SessionRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { PageHeader } from "@/components/PageHeader";
import { Detail, Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { ApiError, api } from "@/lib/api";
import { dateTime, describeAgent } from "@/modules/administration/labels";
import { TwoFactorPanel } from "./TwoFactorPanel";

export function AccountPage() {
  const { user } = useAuth();
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => { api<{ sessions: SessionRow[] }>("/users/me/sessions").then((r) => setSessions(r.sessions)).catch((e) => setError(e instanceof ApiError ? e.message : "Could not load sessions.")); }, []);
  useEffect(load, [load]);

  const act = async (key: string, path: string, done: string): Promise<void> => {
    setBusy(key); setError(null); setNotice(null);
    try { await api(path, { method: "POST" }); setNotice(done); load(); } catch (e) { setError(e instanceof ApiError ? e.message : "Could not reach the server."); } finally { setBusy(null); }
  };
  if (!user) return null;
  const others = sessions.filter((s) => !s.current).length;
  return (
    <div className="space-y-5">
      <PageHeader title="Account settings" description="Your sign-in details and the places you are signed in." />
      <Section title="Profile" actions={<Link to="/account/password" className="text-xs text-navy-700 hover:underline">Change password</Link>}>
        <dl className="grid gap-4 md:grid-cols-4">
          <Detail label="Name">{user.fullName}</Detail>
          <Detail label="Username">{user.username}</Detail>
          <Detail label="Role">{ROLE_LABELS[user.role]}</Detail>
          <Detail label="Branches">{user.branches.map((b) => b.name).join(", ")}</Detail>
        </dl>
      </Section>
      <TwoFactorPanel />
      <Section title="Where you are signed in" description="If you see a device you do not recognise, sign it out and change your password."
        actions={others > 0 ? <Button variant="secondary" className="h-8 text-xs" loading={busy === "all"} onClick={() => void act("all", "/users/me/sessions/revoke-others", "Signed out everywhere else.")}>Sign out all other sessions</Button> : undefined}>
        {notice && <p role="status" className="mb-3 rounded bg-ok-bg px-3 py-2 text-xs text-ok">{notice}</p>}
        {error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{error}</p>}
        <ul className="divide-y divide-line" aria-label="Active sessions">
          {sessions.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-4 py-2.5 text-[13px]">
              <span>
                <span className="font-medium">{describeAgent(s.userAgent)}</span>{s.current && <span className="ml-2 rounded bg-ok-bg px-1.5 py-0.5 text-[11px] text-ok">This session</span>}
                <span className="block text-xs text-ink-faint">Signed in {dateTime(s.createdAt)} · {s.ip ?? "unknown address"} · expires {dateTime(s.expiresAt)}</span>
              </span>
              {!s.current && <Button variant="secondary" className="h-8 text-xs" loading={busy === s.id} onClick={() => void act(s.id, `/users/me/sessions/${s.id}/revoke`, "Session signed out.")}>Sign out</Button>}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
