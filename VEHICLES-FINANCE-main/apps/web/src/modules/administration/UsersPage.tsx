import { useCallback, useEffect, useState } from "react";
import { KeyRound, LockOpen, LogOut, Pencil, Plus, Power, ShieldOff, UserCheck } from "lucide-react";
import { GLOBAL_BRANCH_ROLES, ROLES, ROLE_LABELS, canManageRole, type AdminUserRow, type Role } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { DataTable, type Column } from "@/components/DataTable";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/FormControls";
import { Modal } from "@/components/ui/Modal";
import { ApiError, api } from "@/lib/api";
import { dateTime } from "./labels";

type Dialog =
  | { kind: "form"; id: string | null; username: string; fullName: string; email: string; role: Role; branchIds: string[]; password: string }
  | { kind: "reset"; user: AdminUserRow; password: string }
  | { kind: "confirm"; user: AdminUserRow; action: "deactivate" | "reactivate" | "revoke" | "unlock" | "reset2fa" };

const CONFIRM_TEXT = {
  deactivate: { title: "Deactivate", body: "They are signed out at once and cannot sign in again until reactivated. Their history stays.", button: "Deactivate", danger: true },
  reactivate: { title: "Reactivate", body: "They can sign in again with their existing password.", button: "Reactivate", danger: false },
  revoke: { title: "Sign out everywhere for", body: "Every browser they are signed in on is signed out. They can sign in again.", button: "Sign out everywhere", danger: true },
  reset2fa: { title: "Turn off two-step verification for", body: "Use this when they have lost their phone and backup codes. Their sessions end, their authenticator is removed and they must choose a new password at next sign-in. They can set up two-step verification again afterwards.", button: "Turn off two-step", danger: true },
  unlock: { title: "Unlock", body: "Clears the failed sign-in count so they can try again now.", button: "Unlock account", danger: false },
} as const;

export function UsersPage() {
  const { user: me, can } = useAuth();
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const canCreate = can("administration:create");
  const canEdit = can("administration:edit");

  const load = useCallback(() => {
    setLoading(true);
    api<{ users: AdminUserRow[] }>("/users").then((r) => { setUsers(r.users); setError(null); }).catch((e) => setError(e instanceof ApiError ? e.message : "Could not load users.")).finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);
  useEffect(() => { if (notice) { const t = setTimeout(() => setNotice(null), 5000); return () => clearTimeout(t); } return undefined; }, [notice]);

  const rolesAllowed = ROLES.filter((r) => me && (me.role === "super_admin" || (r !== "super_admin" && r !== "company_admin")));
  const manageable = (u: AdminUserRow): boolean => !!me && canEdit && canManageRole(me.role, u.role) && u.id !== me.id;
  const visible = users.filter((u) => !q.trim() || `${u.fullName} ${u.username} ${u.email ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()));

  const fail = (e: unknown): void => {
    if (e instanceof ApiError) { if (e.fields) setErrors(e.fields); setFormError(e.fields ? "Please correct the highlighted fields." : e.message); }
    else setFormError("Could not reach the server.");
  };

  const open = (u: AdminUserRow | null): void => {
    setErrors({}); setFormError(null);
    setDialog(u
      ? { kind: "form", id: u.id, username: u.username, fullName: u.fullName, email: u.email ?? "", role: u.role, branchIds: u.branches.map((b) => b.id), password: "" }
      : { kind: "form", id: null, username: "", fullName: "", email: "", role: rolesAllowed.includes("finance_officer") ? "finance_officer" : rolesAllowed[0]!, branchIds: [], password: "" });
  };

  const save = async (): Promise<void> => {
    if (dialog?.kind !== "form") return;
    setBusy(true); setErrors({}); setFormError(null);
    try {
      if (dialog.id) {
        const r = await api<{ signedOut: boolean }>(`/users/${dialog.id}`, { method: "PATCH", body: { fullName: dialog.fullName, email: dialog.email, role: dialog.role, branchIds: dialog.branchIds } });
        setNotice(r.signedOut ? "User updated. Their access changed, so they have been signed out and will get the new access when they sign in again." : "User updated.");
      } else {
        await api("/users", { body: { username: dialog.username, fullName: dialog.fullName, email: dialog.email, role: dialog.role, password: dialog.password, branchIds: dialog.branchIds } });
        setNotice("User created. They must change the temporary password at first sign-in.");
      }
      setDialog(null); load();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const run = async (): Promise<void> => {
    if (!dialog || dialog.kind === "form") return;
    setBusy(true); setErrors({}); setFormError(null);
    try {
      if (dialog.kind === "reset") {
        await api(`/users/${dialog.user.id}/reset-password`, { body: { password: dialog.password } });
        setNotice(`Password reset for ${dialog.user.fullName}. They must choose a new one at next sign-in.`);
      } else {
        const path = { deactivate: "deactivate", reactivate: "reactivate", revoke: "sessions/revoke", unlock: "unlock", reset2fa: "two-factor/reset" }[dialog.action];
        await api(`/users/${dialog.user.id}/${path}`, { method: "POST" });
        setNotice({ deactivate: "User deactivated.", reactivate: "User reactivated.", revoke: "Signed out everywhere.", unlock: "Account unlocked.", reset2fa: "Two-step verification turned off. They must set a new password at next sign-in." }[dialog.action]);
      }
      setDialog(null); load();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const columns: Column<AdminUserRow>[] = [
    { key: "name", header: "Name", render: (u) => <span><span className="font-medium">{u.fullName}</span><span className="block text-xs text-ink-faint">{u.username}{u.email ? ` · ${u.email}` : ""}</span></span> },
    { key: "role", header: "Role", render: (u) => ROLE_LABELS[u.role] },
    { key: "branches", header: "Branches", render: (u) => (GLOBAL_BRANCH_ROLES.has(u.role) ? <span className="text-ink-faint">All branches</span> : u.branches.map((b) => b.name).join(", ") || <span className="text-bad">None</span>) },
    { key: "status", header: "Status", render: (u) => (!u.isActive ? <span className="text-ink-faint">Inactive</span> : u.lockedUntil ? <span className="text-bad">Locked</span> : u.mustChangePassword ? <span className="text-warn">Must change password</span> : <span className="text-ok">Active</span>) },
    { key: "tfa", header: "Two-step", render: (u) => (u.twoFactorEnabled ? <span className="text-ok">On</span> : <span className="text-ink-faint">Off</span>) },
    { key: "last", header: "Last sign-in", render: (u) => dateTime(u.lastLoginAt) },
  ];

  const set = (patch: Partial<Extract<Dialog, { kind: "form" }>>): void => setDialog((d) => (d?.kind === "form" ? { ...d, ...patch } : d));
  const global = dialog?.kind === "form" && GLOBAL_BRANCH_ROLES.has(dialog.role);

  return (
    <div>
      <PageHeader title="Users" description="Who can sign in, what role they hold and which branches they can work in. Changes to a role or branches sign the person out so the new access applies at once." actions={canCreate ? <Button onClick={() => open(null)}><Plus className="h-4 w-4" /> New user</Button> : undefined} />
      {notice && <p role="status" className="mb-3 rounded bg-ok-bg px-3 py-2 text-xs text-ok">{notice}</p>}
      {error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{error}</p>}
      <div className="mb-3"><input type="search" aria-label="Search users" placeholder="Name, username or email" value={q} onChange={(e) => setQ(e.target.value)} className="h-8 w-64 rounded border border-line bg-white px-2 text-xs" /></div>
      <DataTable<AdminUserRow> columns={columns} rows={visible} rowKey={(u) => u.id} loading={loading} total={visible.length} page={1} pageSize={1000} onPage={() => undefined} sort={{ key: "", dir: "asc" }} onSort={() => undefined}
        empty={{ title: "No users", hint: q ? "No one matches that search." : "Add the first user." }}
        rowActions={(u) => manageable(u) ? (
          <span className="flex gap-1">
            <Button variant="ghost" className="h-7 px-2" aria-label={`Edit ${u.fullName}`} title="Edit" onClick={() => open(u)}><Pencil className="h-4 w-4" /></Button>
            <Button variant="ghost" className="h-7 px-2" aria-label={`Reset password for ${u.fullName}`} title="Reset password" onClick={() => { setErrors({}); setFormError(null); setDialog({ kind: "reset", user: u, password: "" }); }}><KeyRound className="h-4 w-4" /></Button>
            {u.lockedUntil && <Button variant="ghost" className="h-7 px-2" aria-label={`Unlock ${u.fullName}`} title="Unlock" onClick={() => { setFormError(null); setDialog({ kind: "confirm", user: u, action: "unlock" }); }}><LockOpen className="h-4 w-4" /></Button>}
            {u.twoFactorEnabled && u.id !== me?.id && <Button variant="ghost" className="h-7 px-2" aria-label={`Turn off two-step verification for ${u.fullName}`} title="Turn off two-step verification" onClick={() => { setFormError(null); setDialog({ kind: "confirm", user: u, action: "reset2fa" }); }}><ShieldOff className="h-4 w-4" /></Button>}
            {u.activeSessions > 0 && <Button variant="ghost" className="h-7 px-2" aria-label={`Sign ${u.fullName} out everywhere`} title={`Sign out everywhere (${u.activeSessions} active)`} onClick={() => { setFormError(null); setDialog({ kind: "confirm", user: u, action: "revoke" }); }}><LogOut className="h-4 w-4" /></Button>}
            <Button variant="ghost" className="h-7 px-2" aria-label={`${u.isActive ? "Deactivate" : "Reactivate"} ${u.fullName}`} title={u.isActive ? "Deactivate" : "Reactivate"} onClick={() => { setFormError(null); setDialog({ kind: "confirm", user: u, action: u.isActive ? "deactivate" : "reactivate" }); }}>{u.isActive ? <Power className="h-4 w-4" /> : <UserCheck className="h-4 w-4" />}</Button>
          </span>
        ) : null}
      />
      {dialog?.kind === "form" && (
        <Modal title={dialog.id ? "Edit user" : "New user"} onClose={() => setDialog(null)} footer={<><Button variant="secondary" onClick={() => setDialog(null)}>Cancel</Button><Button loading={busy} onClick={() => void save()}>Save</Button></>}>
          <div className="space-y-3">
            {formError && <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{formError}</p>}
            <Field label="Username" required value={dialog.username} onChange={(e) => set({ username: e.target.value })} error={errors.username} disabled={!!dialog.id} maxLength={50} hint={dialog.id ? "A username cannot be changed" : "Letters, numbers, dot, dash and underscore"} autoComplete="off" />
            <Field label="Full name" required value={dialog.fullName} onChange={(e) => set({ fullName: e.target.value })} error={errors.fullName} maxLength={100} />
            <Field label="Email" type="email" value={dialog.email} onChange={(e) => set({ email: e.target.value })} error={errors.email} maxLength={120} />
            <SelectField label="Role" required options={rolesAllowed.concat(dialog.id && !rolesAllowed.includes(dialog.role) ? [dialog.role] : []).map((r) => ({ value: r, label: ROLE_LABELS[r] }))} value={dialog.role} onChange={(e) => set({ role: e.target.value as Role })} error={errors.role} disabled={dialog.id === me?.id} />
            {!dialog.id && <Field label="Temporary password" required type="password" value={dialog.password} onChange={(e) => set({ password: e.target.value })} error={errors.password} autoComplete="new-password" hint="At least 10 characters with upper case, lower case and a number. They must change it at first sign-in." />}
            <fieldset>
              <legend className="mb-1 text-xs font-medium text-ink-soft">Branches{!global && <span className="ml-0.5 text-bad">*</span>}</legend>
              {global ? <p className="text-xs text-ink-faint">Administrators can work in every branch.</p> : (
                <div className="space-y-1 rounded border border-line p-2">
                  {(me?.branches ?? []).map((b) => (
                    <label key={b.id} className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={dialog.branchIds.includes(b.id)} onChange={(e) => set({ branchIds: e.target.checked ? [...dialog.branchIds, b.id] : dialog.branchIds.filter((x) => x !== b.id) })} /> {b.name}</label>
                  ))}
                </div>
              )}
              {errors.branchIds && <p className="mt-1 text-xs text-bad">{errors.branchIds}</p>}
            </fieldset>
          </div>
        </Modal>
      )}
      {dialog?.kind === "reset" && (
        <Modal title={`Reset password for ${dialog.user.fullName}`} width="sm" onClose={() => setDialog(null)} footer={<><Button variant="secondary" onClick={() => setDialog(null)}>Cancel</Button><Button loading={busy} onClick={() => void run()}>Reset password</Button></>}>
          <div className="space-y-3">
            {formError && <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{formError}</p>}
            <Field label="Temporary password" required type="password" value={dialog.password} onChange={(e) => setDialog({ ...dialog, password: e.target.value })} error={errors.password} autoComplete="new-password" hint="Tell them this password in person. They are signed out and must choose their own at next sign-in." />
          </div>
        </Modal>
      )}
      {dialog?.kind === "confirm" && (
        <Modal title={`${CONFIRM_TEXT[dialog.action].title} ${dialog.user.fullName}?`} width="sm" onClose={() => setDialog(null)} footer={<><Button variant="secondary" onClick={() => setDialog(null)}>Cancel</Button><Button variant={CONFIRM_TEXT[dialog.action].danger ? "danger" : "primary"} loading={busy} onClick={() => void run()}>{CONFIRM_TEXT[dialog.action].button}</Button></>}>
          {formError && <p role="alert" className="mb-2 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{formError}</p>}
          <p className="text-[13px] text-ink-soft">{CONFIRM_TEXT[dialog.action].body}</p>
        </Modal>
      )}
    </div>
  );
}
