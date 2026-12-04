import { useEffect, useState } from "react";
import { companySettingsSchema, type CompanySettings, type SystemInfo } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { PageHeader } from "@/components/PageHeader";
import { Detail, Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { TextareaField } from "@/components/ui/FormControls";
import { ApiError, api } from "@/lib/api";
import { dateTime } from "@/modules/administration/labels";
import { useCompany } from "./CompanyContext";

const bytes = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`);
const uptime = (s: number): string => (s >= 86400 ? `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h` : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(s / 60)} min`);

export function SettingsPage() {
  const { can } = useAuth();
  const { company, set } = useCompany();
  const [form, setForm] = useState<CompanySettings>(company);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const canEdit = can("settings:edit");
  useEffect(() => setForm(company), [company]);
  useEffect(() => { api<SystemInfo>("/settings/system").then(setInfo).catch(() => undefined); }, []);

  const save = async (): Promise<void> => {
    setErrors({}); setMsg(null);
    const parsed = companySettingsSchema.safeParse(form);
    if (!parsed.success) { setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message]))); return; }
    setBusy(true);
    try {
      const r = await api<{ company: CompanySettings }>("/settings/company", { method: "PUT", body: parsed.data });
      set(r.company); setMsg({ ok: true, text: "Company profile saved." });
    } catch (e) {
      if (e instanceof ApiError && e.fields) setErrors(e.fields);
      setMsg({ ok: false, text: e instanceof ApiError ? (e.fields ? "Please correct the highlighted fields." : e.message) : "Could not reach the server." });
    } finally { setBusy(false); }
  };
  const on = (k: keyof CompanySettings) => (e: { target: { value: string } }): void => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="space-y-5">
      <PageHeader title="Settings" description="Company details used on printed receipts and vouchers, on report headings and in the sidebar, and the state of the system." />
      <Section title="Company profile" description="Shown on printed documents and report headings. Branch names and addresses come from the branch records." actions={canEdit ? <Button loading={busy} onClick={() => void save()}>Save</Button> : undefined}>
        {msg && <p role={msg.ok ? "status" : "alert"} className={`mb-3 rounded px-3 py-2 text-xs ${msg.ok ? "bg-ok-bg text-ok" : "bg-bad-bg text-bad"}`}>{msg.text}</p>}
        <div className="grid max-w-3xl gap-4 md:grid-cols-2">
          <Field label="Company name" value={form.companyName} onChange={on("companyName")} error={errors.companyName} maxLength={100} disabled={!canEdit} />
          <Field label="Phone" value={form.phone} onChange={on("phone")} error={errors.phone} maxLength={30} disabled={!canEdit} />
          <Field label="Email" type="email" value={form.email} onChange={on("email")} error={errors.email} maxLength={120} disabled={!canEdit} />
          <Field label="Receipt footer" value={form.receiptFooter} onChange={on("receiptFooter")} error={errors.receiptFooter} maxLength={200} disabled={!canEdit} hint="A line printed at the foot of every receipt, for example a jurisdiction note." />
          <div className="md:col-span-2"><TextareaField label="Registered address" rows={2} value={form.address} onChange={on("address")} error={errors.address} maxLength={300} disabled={!canEdit} /></div>
        </div>
      </Section>
      <Section title="System" description="Live figures from this installation.">
        {!info ? <p className="text-xs text-ink-faint">Loading…</p> : (
          <dl className="grid gap-x-8 gap-y-3 md:grid-cols-3" data-testid="system-info">
            <Detail label="Application version">{info.appVersion}</Detail>
            <Detail label="Server runtime">Node {info.nodeVersion}, up {uptime(info.uptimeSeconds)}</Detail>
            <Detail label="Database">{info.database.version}</Detail>
            <Detail label="Database size">{bytes(info.database.sizeBytes)}</Detail>
            <Detail label="Schema migrations">{info.database.migrations} applied{info.database.latestMigration ? `, latest ${info.database.latestMigration}` : ""}</Detail>
            <Detail label="Sign-in session length">{info.sessionHours} hours</Detail>
            <Detail label="Users">{info.counts.activeUsers} active of {info.counts.users}</Detail>
            <Detail label="Branches">{info.counts.branches}</Detail>
            <Detail label="Customers">{info.counts.customers.toLocaleString("en-IN")}</Detail>
            <Detail label="Finance accounts">{info.counts.financeAccounts.toLocaleString("en-IN")}</Detail>
            <Detail label="Receipts">{info.counts.receipts.toLocaleString("en-IN")}</Detail>
            <Detail label="Vouchers">{info.counts.vouchers.toLocaleString("en-IN")}</Detail>
            <Detail label="Audit entries">{info.counts.auditEntries.toLocaleString("en-IN")}{info.lastAuditAt ? `, last ${dateTime(info.lastAuditAt)}` : ""}</Detail>
          </dl>
        )}
      </Section>
      <Section title="Backup and recovery" description="Backups are taken from the database server, outside the application, so they still exist if the application does not.">
        <ul className="max-w-3xl list-disc space-y-1.5 pl-5 text-[13px] text-ink-soft">
          <li>Run <code className="rounded bg-gray-100 px-1">scripts/backup.sh</code> at least daily (from cron or a scheduler). It writes a compressed, timestamped dump and verifies it can be read back.</li>
          <li>Keep copies on a different machine or storage account, and keep several days of history.</li>
          <li>Restore with <code className="rounded bg-gray-100 px-1">scripts/restore.sh &lt;file&gt; &lt;database&gt;</code> into an empty database, check the figures, then point the application at it.</li>
          <li>Practise a restore regularly. A backup that has never been restored is an assumption.</li>
        </ul>
      </Section>
    </div>
  );
}
