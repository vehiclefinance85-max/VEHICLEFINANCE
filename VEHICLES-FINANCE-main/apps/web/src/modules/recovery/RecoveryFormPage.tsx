import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { RECOVERY_ACCOUNT_STATUSES, formatPaise, type FinanceDetail, type FinanceOfficer } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { AccountPicker, type PickedAccount } from "@/components/AccountPicker";
import { PageHeader } from "@/components/PageHeader";
import { Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { SelectField, TextareaField } from "@/components/ui/FormControls";
import { ApiError, api } from "@/lib/api";

const today = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function RecoveryFormPage() {
  const { branchId } = useAuth();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const presetId = search.get("accountId") ?? "";
  const [account, setAccount] = useState<PickedAccount | null>(null);
  const [facts, setFacts] = useState<FinanceDetail | null>(null);
  const [officers, setOfficers] = useState<FinanceOfficer[]>([]);
  const [v, setV] = useState({ noticeDate: today(), reason: "", recoveryOfficerId: "", vehicleLocation: "", remarks: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(Boolean(presetId));

  useEffect(() => {
    if (!branchId) return;
    api<{ officers: FinanceOfficer[] }>("/recovery/officers").then((r) => setOfficers(r.officers)).catch(() => setOfficers([]));
  }, [branchId]);

  useEffect(() => {
    if (!account || !branchId) { setFacts(null); return; }
    let cancelled = false;
    api<{ account: FinanceDetail }>(`/finance/accounts/${account.id}`).then((r) => !cancelled && setFacts(r.account)).catch(() => !cancelled && setFacts(null));
    return () => { cancelled = true; };
  }, [account, branchId]);

  useEffect(() => {
    if (!presetId || !branchId) { setLoading(false); return; }
    let cancelled = false;
    api<{ account: FinanceDetail }>(`/finance/accounts/${presetId}`)
      .then((r) => !cancelled && setAccount({ id: r.account.id, accountNo: r.account.accountNo, customerName: r.account.customerName, vehicleLabel: `${r.account.vehicleLabel} · ${r.account.registrationNo ?? r.account.vehicleNo}` }))
      .catch(() => undefined)
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [presetId, branchId]);

  if (!branchId) return <PageHeader title="New recovery case" description="Select a branch in the top bar first." />;
  if (loading) return <p className="text-ink-faint">Loading…</p>;

  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((s) => ({ ...s, [k]: e.target.value }));
  const officerOptions = [{ value: "", label: "Not assigned" }, ...officers.map((o) => ({ value: o.id, label: o.fullName }))];
  const eligible = facts ? (RECOVERY_ACCOUNT_STATUSES as readonly string[]).includes(facts.storedStatus) : true;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setFormError(null);
    try {
      const r = await api<{ id: string }>("/recovery/cases", { body: { accountId: account?.id ?? "", ...v } });
      navigate(`/finance/recovery/${r.id}`, { state: { notice: "Recovery case opened." } });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.fields) setErrors(err.fields);
        setFormError(err.fields ? "Please correct the highlighted fields." : err.message);
      } else setFormError("Could not reach the server. Please try again.");
      setBusy(false);
    }
  };

  return (
    <div className="max-w-3xl">
      <PageHeader title="New recovery case" description="Open a case when a customer has defaulted and recovery of the vehicle has to begin. You will record each later step (recovery, seizure, yard, release or auction) on the case." />
      <form onSubmit={(e) => void submit(e)} noValidate className="space-y-5">
        {formError && <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{formError}</p>}
        <Section title="Finance account" description="Active, defaulted or seized accounts without an open case.">
          <AccountPicker label="Finance account" required value={account} onChange={setAccount} filter="recoverable=true" error={errors.accountId} />
          {facts && (
            <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-4 text-[13px]">
              <div><dt className="text-xs text-ink-faint">Customer</dt><dd>{facts.customerName}</dd></div>
              <div><dt className="text-xs text-ink-faint">Vehicle</dt><dd>{facts.vehicleLabel} · {facts.registrationNo ?? facts.vehicleNo}</dd></div>
              <div><dt className="text-xs text-ink-faint">Outstanding</dt><dd className="tabular-nums">{formatPaise(facts.outstanding)}</dd></div>
              <div><dt className="text-xs text-ink-faint">Overdue</dt><dd className="tabular-nums text-bad">{formatPaise(facts.overdueAmount)} ({facts.overdueCount} installments)</dd></div>
            </dl>
          )}
          {!eligible && <p className="mt-3 text-xs text-bad">This account is {facts?.storedStatus}, so a recovery case cannot be opened.</p>}
        </Section>
        <Section title="Notice">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Notice date" required type="date" value={v.noticeDate} onChange={set("noticeDate")} error={errors.noticeDate} />
            <SelectField label="Recovery officer" options={officerOptions} value={v.recoveryOfficerId} onChange={set("recoveryOfficerId")} error={errors.recoveryOfficerId} />
            <div className="sm:col-span-2"><Field label="Reason for recovery" required value={v.reason} onChange={set("reason")} error={errors.reason} placeholder="e.g. 3 installments missed" maxLength={300} /></div>
            <div className="sm:col-span-2"><Field label="Vehicle location (if known)" value={v.vehicleLocation} onChange={set("vehicleLocation")} error={errors.vehicleLocation} /></div>
            <div className="sm:col-span-2"><TextareaField label="Remarks" value={v.remarks} onChange={set("remarks")} error={errors.remarks} /></div>
          </div>
        </Section>
        <div className="flex gap-2">
          <Button type="submit" loading={busy} disabled={!eligible}>Open case</Button>
          <Button variant="secondary" onClick={() => navigate("/finance/recovery")}>Cancel</Button>
        </div>
      </form>
    </div>
  );
}
