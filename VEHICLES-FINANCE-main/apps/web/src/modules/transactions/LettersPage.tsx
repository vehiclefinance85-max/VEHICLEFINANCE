import { useState } from "react";
import { Link } from "react-router-dom";
import { Download, FilePen, Search } from "lucide-react";
import { LETTER_TYPES, type LetterRow } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { AccountPicker, type PickedAccount } from "@/components/AccountPicker";
import { DataTable, type Column } from "@/components/DataTable";
import { IssueModal, downloadLetter, letterLabel } from "@/components/LettersPanel";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { PAGE_SIZE, useServerList } from "@/hooks/useServerList";
import { ApiError } from "@/lib/api";
import { formatDate } from "@/modules/customers/labels";

export function LettersPage() {
  const { can, branchId } = useAuth();
  const [letterType, setLetterType] = useState("");
  const [choosing, setChoosing] = useState(false);
  const [account, setAccount] = useState<PickedAccount | null>(null);
  const list = useServerList<LetterRow>("/letters", { key: "issuedAt", dir: "desc" }, { letterType });

  const columns: Column<LetterRow>[] = [
    { key: "letterNo", header: "Letter No" },
    { key: "letterDate", header: "Date", render: (l) => formatDate(l.letterDate) },
    { key: "letterType", header: "Letter", render: (l) => letterLabel(l.letterType) },
    { key: "accountNo", header: "Account", render: (l) => <Link className="text-primary hover:underline" to={`/finance/accounts/${l.accountId}`}>{l.accountNo}</Link> },
    { key: "customerName", header: "Customer" },
    { key: "caseNo", header: "Case", render: (l) => l.caseNo ?? "—" },
    { key: "issuedByName", header: "Issued by", render: (l) => l.issuedByName ?? "—" },
  ];
  const input = "h-8 rounded border border-line bg-white px-2 text-xs";
  const close = () => { setChoosing(false); setAccount(null); };
  return (
    <div>
      <PageHeader
        title="Letters"
        description="Demand notices, notices of repossession and No Objection Certificates. An issued letter is a permanent record and can be downloaded again exactly as it was issued."
        actions={can("finance:create") && <Button onClick={() => setChoosing(true)} disabled={!branchId}><FilePen className="h-4 w-4" /> Issue letter</Button>}
      />
      {list.error && <p role="alert" className="mb-3 rounded bg-bad-bg px-3 py-2 text-xs text-bad">{list.error}</p>}
      {!branchId ? (
        <p className="rounded border border-dashed border-line bg-white p-6 text-sm text-ink-soft">Select a branch in the top bar to see its letters.</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-ink-faint" aria-hidden />
              <input type="search" aria-label="Search letters" placeholder="Letter no, account or customer" value={list.search} onChange={(e) => list.setSearch(e.target.value)} className={`${input} w-[20rem] max-w-full pl-8`} />
            </div>
            <select aria-label="Filter by letter type" value={letterType} onChange={(e) => setLetterType(e.target.value)} className={input}>
              <option value="">All letters</option>
              {LETTER_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </div>
          <DataTable<LetterRow>
            columns={columns} rows={list.rows} rowKey={(l) => l.id} loading={list.loading} total={list.total} page={list.page} pageSize={PAGE_SIZE}
            onPage={list.setPage} sort={list.sort} onSort={list.onSort}
            empty={list.filtered ? { title: "No matching letters", hint: "Try a different search or clear the filter." } : { title: "No letters yet", hint: can("finance:create") ? "Issue a letter against a finance account." : "No letters have been issued in this branch." }}
            rowActions={(l) => (
              <Button variant="ghost" className="h-7 px-2" aria-label={`Download ${l.letterNo}`} title="Download PDF" onClick={() => void downloadLetter(l).catch((e) => list.setError(e instanceof ApiError ? e.message : "Could not download the letter."))}>
                <Download className="h-4 w-4" />
              </Button>
            )}
          />
        </>
      )}
      {choosing && !account && (
        <Modal title="Choose the finance account" onClose={close} footer={<Button variant="secondary" onClick={close}>Cancel</Button>}>
          <AccountPicker label="Finance account" value={account} onChange={setAccount} filter="" required hint="Search by account number, customer or vehicle." />
        </Modal>
      )}
      {choosing && account && <IssueModal accountId={account.id} onClose={close} onDone={() => { close(); list.reload(); }} />}
    </div>
  );
}
