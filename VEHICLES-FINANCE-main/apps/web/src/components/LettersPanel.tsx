import { useCallback, useEffect, useState } from "react";
import { Download, FilePen } from "lucide-react";
import { LETTER_TYPES, type LetterRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { Section } from "@/components/Section";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { ApiError, api, download } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";

export const letterLabel = (v: string): string => LETTER_TYPES.find((t) => t.value === v)?.label ?? v;
export const downloadLetter = (l: Pick<LetterRow, "id" | "letterNo">): Promise<void> => download(`/letters/${l.id}/pdf`, `${l.letterNo}.pdf`);

interface Option { value: string; label: string; help: string; reason: string | null }

/** Letters for one finance account: the ones already issued, and a way to issue another. */
export function LettersPanel({ accountId, canIssue }: { accountId: string; canIssue: boolean }) {
  const { branchId } = useAuth();
  const [rows, setRows] = useState<LetterRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [issuing, setIssuing] = useState(false);

  const load = useCallback(async () => {
    try { setRows((await api<{ rows: LetterRow[] }>(`/letters?accountId=${accountId}&pageSize=100`)).rows); setError(null); }
    catch (e) { setError(e instanceof ApiError ? e.message : "Could not load letters."); }
  }, [accountId]);
  useEffect(() => { if (branchId) void load(); }, [load, branchId]);

  const open = async (l: LetterRow) => { try { await downloadLetter(l); } catch (e) { setError(e instanceof ApiError ? e.message : "Could not download the letter."); } };

  return (
    <Section
      title="Letters"
      description="Demand notices, repossession notices and No Objection Certificates issued on this account. An issued letter is never changed; a fresh one is issued instead."
      actions={canIssue && <Button variant="secondary" className="h-8" onClick={() => setIssuing(true)}><FilePen className="h-4 w-4" /> Issue letter</Button>}
    >
      <div data-testid="letters-panel">
        {error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{error}</p>}
        {rows === null ? <p className="text-xs text-ink-soft">Loading…</p> : rows.length === 0 ? <p className="text-[13px] text-ink-soft">No letters issued on this account.</p> : (
          <ul className="divide-y divide-line">
            {rows.map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-3 py-2.5">
                <div>
                  <p className="text-[13px] font-medium">{letterLabel(l.letterType)} <span className="font-normal text-ink-soft">· {l.letterNo}</span></p>
                  <p className="text-xs text-ink-soft">{formatDate(l.letterDate)}{l.caseNo ? ` · Case ${l.caseNo}` : ""}{l.issuedByName ? ` · ${l.issuedByName}` : ""}</p>
                </div>
                <Button variant="ghost" className="h-7 px-2" aria-label={`Download ${l.letterNo}`} title="Download PDF" onClick={() => void open(l)}><Download className="h-4 w-4" /></Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {issuing && <IssueModal accountId={accountId} onClose={() => setIssuing(false)} onDone={async () => { setIssuing(false); await load(); }} />}
    </Section>
  );
}

export function IssueModal({ accountId, onClose, onDone }: { accountId: string; onClose: () => void; onDone: (l: LetterRow) => Promise<void> | void }) {
  const [options, setOptions] = useState<Option[] | null>(null);
  const [pick, setPick] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ options: Option[] }>(`/letters/options?accountId=${accountId}`)
      .then((r) => { setOptions(r.options); setPick(r.options.find((o) => !o.reason)?.value ?? ""); })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not check which letters can be issued."));
  }, [accountId]);
  const issue = async () => {
    if (!pick) return;
    setBusy(true); setError(null);
    try {
      const r = await api<{ letter: LetterRow }>("/letters", { body: { accountId, letterType: pick } });
      await downloadLetter(r.letter).catch(() => undefined);
      await onDone(r.letter);
    } catch (e) { setError(e instanceof ApiError ? e.message : "Could not issue the letter."); }
    finally { setBusy(false); }
  };
  return (
    <Modal title="Issue a letter" onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!pick} onClick={() => void issue()}>Issue and download</Button></>}>
      <div className="space-y-3" data-testid="issue-letter">
        {error && <p role="alert" className="rounded bg-bad-bg px-3 py-2 text-xs text-bad">{error}</p>}
        {options === null && !error && <p className="text-xs text-ink-soft">Checking the account…</p>}
        {options?.map((o) => (
          <label key={o.value} className={`flex items-start gap-2.5 rounded border border-line p-3 ${o.reason ? "bg-gray-50 text-ink-faint" : "cursor-pointer hover:border-gray-300"}`}>
            <input type="radio" name="letter" className="mt-1" value={o.value} disabled={!!o.reason} checked={pick === o.value} onChange={() => setPick(o.value)} />
            <span>
              <span className="block text-[13px] font-medium">{o.label}</span>
              <span className="block text-xs text-ink-soft">{o.reason ? `Not available: ${o.reason}.` : o.help}</span>
            </span>
          </label>
        ))}
        <p className="text-xs text-ink-soft">The figures are taken as they stand today and stored with the letter.</p>
      </div>
    </Modal>
  );
}
