import type pg from "pg";
import { disbursementLines, formatPaise, interestShare } from "@vfe/shared";
import { assertPeriodOpen } from "./periodLock.js";

/**
 * Every customer receipt is posted to the books in the same transaction that records it:
 * Dr Cash in Hand (cash) or Bank Account (everything else) / Cr Hire Purchase Receivable (the principal) and Cr Interest Income
 * (the interest on the installments the receipt pays, recognised as it is collected).
 * The voucher number is the receipt number, so a receipt and its entry can always be traced to each other.
 */
export async function postCollectionVoucher(
  client: pg.PoolClient,
  r: { allocations: { installmentId: string; amount: number }[]; receiptId: string; receiptNo: string; branchId: string; financeAccountId: string; date: string; amount: number; mode: string; accountNo: string; userId: string },
): Promise<void> {
  await assertPeriodOpen(client, r.branchId, r.date);
  const accts = await client.query<{ system_key: string; id: string }>("SELECT system_key, id FROM ledger_accounts WHERE system_key IN ('cash','bank','hp_receivable','interest_income')");
  const id = (k: string): string => {
    const a = accts.rows.find((x) => x.system_key === k);
    if (!a) throw new Error(`System ledger account '${k}' is missing`);
    return a.id;
  };
  const v = await client.query<{ id: string }>(
    `INSERT INTO vouchers (voucher_no, voucher_type, branch_id, voucher_date, narration, total, receipt_id, created_by)
     VALUES ($1,'collection',$2,$3,$4,$5,$6,$7) RETURNING id`,
    [r.receiptNo, r.branchId, r.date, `Receipt ${r.receiptNo} from account ${r.accountNo} (${formatPaise(r.amount)})`, r.amount, r.receiptId, r.userId]);
  const vid = v.rows[0]!.id;
  // Interest share: what each installment had received before this receipt decides how much of this payment is interest.
  const ids = r.allocations.map((a) => a.installmentId);
  const insts = (await client.query<{ id: string; interest: string; amount: string; paid: string }>(
    `SELECT i.id, i.interest, i.amount,
            COALESCE((SELECT sum(ra.amount) FROM receipt_allocations ra WHERE ra.installment_id = i.id AND ra.receipt_id <> $2
                        AND NOT EXISTS (SELECT 1 FROM receipts x WHERE x.id = ra.receipt_id AND x.status = 'reversed')), 0) AS paid
       FROM finance_installments i WHERE i.id = ANY($1::uuid[])`, [ids, r.receiptId])).rows;
  let interest = 0;
  for (const a of r.allocations) {
    const i = insts.find((x) => x.id === a.installmentId);
    if (i) interest += interestShare(Number(i.paid), a.amount, Number(i.interest), Number(i.amount));
  }
  const principal = r.amount - interest;
  let seq = 1;
  await client.query("INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit) VALUES ($1,$2,$3,$4,0)", [vid, seq++, id(r.mode === "cash" ? "cash" : "bank"), r.amount]);
  if (principal > 0)
    await client.query("INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit, finance_account_id) VALUES ($1,$2,$3,0,$4,$5)", [vid, seq++, id("hp_receivable"), principal, r.financeAccountId]);
  if (interest > 0)
    await client.query("INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit, finance_account_id) VALUES ($1,$2,$3,0,$4,$5)", [vid, seq++, id("interest_income"), interest, r.financeAccountId]);
}

/** Reversing a receipt reverses its entry in the same transaction, so the books never disagree with the receipts. */
export async function reverseCollectionVoucher(client: pg.PoolClient, receiptId: string, userId: string, reason: string): Promise<void> {
  const v = (await client.query<{ branch_id: string; voucher_date: string }>("SELECT branch_id, voucher_date::text AS voucher_date FROM vouchers WHERE receipt_id = $1", [receiptId])).rows[0];
  if (v) await assertPeriodOpen(client, v.branch_id, v.voucher_date);
  const res = await client.query(
    "UPDATE vouchers SET status='reversed', reversal_reason=$3, reversed_at=now(), reversed_by=$2 WHERE receipt_id=$1 AND status='posted'", [receiptId, userId, reason]);
  if (res.rowCount !== 1) throw new Error("The receipt's ledger entry is missing or already reversed");
}

/**
 * Activating a finance account (its first move out of pending) posts the loan to the books once:
 * Dr Hire Purchase Receivable (the principal, with any financed charges), Cr Bank (the finance paid out), and the charges to
 * their own accounts. A loan financed before the branch's opening balances belongs to those balances and is not posted again.
 */
export async function postDisbursementVoucher(client: pg.PoolClient, accountId: string, userId: string): Promise<void> {
  const a = (await client.query<{ account_no: string; branch_id: string; finance_date: string; finance_amount: string; doc_charges: string; rto_charges: string; hp_charges: string; charges_financed: boolean; payment_mode: string }>(
    `SELECT account_no, branch_id, finance_date::text AS finance_date, finance_amount, doc_charges, rto_charges, hp_charges, charges_financed, payment_mode FROM finance_accounts WHERE id = $1`, [accountId])).rows[0];
  if (!a) throw new Error("Finance account not found");
  const done = await client.query("SELECT 1 FROM vouchers WHERE finance_account_id = $1 AND voucher_type = 'disbursement'", [accountId]);
  if (done.rowCount) return;
  const opening = await client.query("SELECT 1 FROM vouchers WHERE branch_id = $1 AND voucher_type = 'opening' AND status = 'posted' AND voucher_date > $2", [a.branch_id, a.finance_date]);
  if (opening.rowCount) return;
  await assertPeriodOpen(client, a.branch_id, a.finance_date);
  const lines = disbursementLines({ financeAmount: Number(a.finance_amount), docCharges: Number(a.doc_charges), rtoCharges: Number(a.rto_charges), hpCharges: Number(a.hp_charges), chargesFinanced: a.charges_financed, cash: a.payment_mode === "cash" });
  const accts = await client.query<{ system_key: string; id: string }>("SELECT system_key, id FROM ledger_accounts WHERE system_key IS NOT NULL");
  const total = lines.reduce((s, l) => s + l.debit, 0);
  const no = `DV${(await client.query<{ n: string }>("SELECT nextval('disbursement_voucher_seq') AS n")).rows[0]!.n.padStart(6, "0")}`;
  const v = await client.query<{ id: string }>(
    `INSERT INTO vouchers (voucher_no, voucher_type, branch_id, voucher_date, narration, total, finance_account_id, created_by)
     VALUES ($1,'disbursement',$2,$3,$4,$5,$6,$7) RETURNING id`,
    [no, a.branch_id, a.finance_date, `Finance disbursed on account ${a.account_no} (${formatPaise(Number(a.finance_amount))})`, total, accountId, userId]);
  let seq = 1;
  for (const l of lines) {
    const acct = accts.rows.find((x) => x.system_key === l.key);
    if (!acct) throw new Error(`System ledger account '${l.key}' is missing`);
    await client.query("INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit, finance_account_id) VALUES ($1,$2,$3,$4,$5,$6)",
      [v.rows[0]!.id, seq++, acct.id, l.debit, l.credit, l.key === "hp_receivable" ? accountId : null]);
  }
}
