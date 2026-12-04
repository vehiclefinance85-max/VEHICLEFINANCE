-- Automatic postings from the finance module.
--   * Activating a finance account posts a Loan Disbursement voucher: Dr Hire Purchase Receivable (the principal),
--     Cr Bank (the finance amount paid out), and the documentation, RTO and hypothecation charges to their own accounts.
--     Charges collected up front are received into cash or bank; financed charges are added to the receivable.
--   * Each customer receipt now splits between principal and interest: Dr Cash or Bank, Cr Hire Purchase Receivable (principal),
--     Cr Interest Income (the interest earned on the installments the receipt pays). Interest is recognised as it is collected.
-- Down payment and initial payment are paid by the customer to the dealer and do not pass through these books.
-- Existing accounts and receipts are brought into line below.

ALTER TABLE ledger_accounts DROP CONSTRAINT ledger_accounts_system_key_check;
ALTER TABLE ledger_accounts ADD CONSTRAINT ledger_accounts_system_key_check
  CHECK (system_key IN ('cash','bank','hp_receivable','retained_earnings','interest_income','doc_income','hp_charges_income','rto_payable'));

UPDATE ledger_accounts SET system_key = 'interest_income' WHERE code = 'INT-INC' AND nature = 'income' AND system_key IS NULL;
UPDATE ledger_accounts SET system_key = 'doc_income'      WHERE code = 'DOC-INC' AND nature = 'income' AND system_key IS NULL;

DO $$
DECLARE k record; c text; nm text;
BEGIN
  FOR k IN SELECT * FROM (VALUES
      ('interest_income',  'INT-INC', 'Interest Income',               'income'),
      ('doc_income',       'DOC-INC', 'Documentation Charges Income',  'income'),
      ('hp_charges_income','HP-INC',  'Hypothecation Charges Income',  'income'),
      ('rto_payable',      'RTO-PAY', 'RTO Charges Payable',           'liability')) AS t(key, code, name, nature) LOOP
    IF NOT EXISTS (SELECT 1 FROM ledger_accounts WHERE system_key = k.key) THEN
      c := k.code; nm := k.name;
      WHILE EXISTS (SELECT 1 FROM ledger_accounts WHERE code = c) LOOP c := left(c || 'X', 20); END LOOP;
      WHILE EXISTS (SELECT 1 FROM ledger_accounts WHERE lower(btrim(name)) = lower(nm)) LOOP nm := left(nm || ' (system)', 100); END LOOP;
      INSERT INTO ledger_accounts (code, name, nature, kind, system_key) VALUES (c, nm, k.nature, 'general', k.key);
    END IF;
  END LOOP;
END $$;

ALTER TABLE vouchers DROP CONSTRAINT vouchers_voucher_type_check;
ALTER TABLE vouchers ADD CONSTRAINT vouchers_voucher_type_check
  CHECK (voucher_type IN ('payment','receipt','journal','contra','collection','opening','closing','disbursement'));
ALTER TABLE vouchers ADD COLUMN finance_account_id uuid REFERENCES finance_accounts(id) ON DELETE RESTRICT;
ALTER TABLE vouchers ADD CONSTRAINT vouchers_disbursement_link CHECK ((voucher_type = 'disbursement') = (finance_account_id IS NOT NULL));
-- One disbursement per account, ever.
CREATE UNIQUE INDEX vouchers_one_disbursement_idx ON vouchers (finance_account_id) WHERE voucher_type = 'disbursement';
CREATE SEQUENCE disbursement_voucher_seq START 1;

CREATE OR REPLACE FUNCTION vouchers_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'Vouchers cannot be deleted; reverse the voucher instead' USING ERRCODE = '23514'; END IF;
  IF OLD.status = 'posted' AND NEW.status = 'reversed' AND
     (NEW.voucher_no, NEW.voucher_type, NEW.branch_id, NEW.voucher_date, NEW.narration, NEW.total, NEW.receipt_id, NEW.finance_account_id, NEW.idempotency_key, NEW.created_by, NEW.created_at)
     IS NOT DISTINCT FROM
     (OLD.voucher_no, OLD.voucher_type, OLD.branch_id, OLD.voucher_date, OLD.narration, OLD.total, OLD.receipt_id, OLD.finance_account_id, OLD.idempotency_key, OLD.created_by, OLD.created_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A voucher can only be reversed, not changed' USING ERRCODE = '23514';
END $$;

-- ------------------------------ bring existing data into line ------------------------------
-- This rewrites the lines of existing customer-receipt vouchers once (the totals do not change), which the line guard would
-- normally forbid, so the guard is switched off for the duration of this migration only.
ALTER TABLE voucher_lines DISABLE TRIGGER voucher_lines_guard_row;

DO $$
DECLARE
  a record; r record; vch uuid; s int; P bigint; C bigint; tot bigint; interest bigint; principal bigint;
  cash_id uuid; bank_id uuid; hp_id uuid; int_id uuid; doc_id uuid; hpc_id uuid; rto_id uuid; upfront_id uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM year_closures WHERE reopened_at IS NULL) THEN
    RAISE EXCEPTION 'A financial year is closed. Reopen closed years before applying this migration, then close them again afterwards, so their profit includes the interest now recognised.';
  END IF;
  SELECT id INTO cash_id FROM ledger_accounts WHERE system_key = 'cash';
  SELECT id INTO bank_id FROM ledger_accounts WHERE system_key = 'bank';
  SELECT id INTO hp_id   FROM ledger_accounts WHERE system_key = 'hp_receivable';
  SELECT id INTO int_id  FROM ledger_accounts WHERE system_key = 'interest_income';
  SELECT id INTO doc_id  FROM ledger_accounts WHERE system_key = 'doc_income';
  SELECT id INTO hpc_id  FROM ledger_accounts WHERE system_key = 'hp_charges_income';
  SELECT id INTO rto_id  FROM ledger_accounts WHERE system_key = 'rto_payable';

  -- 1. Disbursement vouchers for every account that has left 'pending'. Loans financed before a branch's opening-balance date
  --    belong to its opening balances and are not posted again.
  FOR a IN SELECT f.* FROM finance_accounts f
            WHERE f.status <> 'pending'
              AND NOT EXISTS (SELECT 1 FROM vouchers o WHERE o.branch_id = f.branch_id AND o.voucher_type = 'opening' AND o.status = 'posted' AND o.voucher_date > f.finance_date)
            ORDER BY COALESCE(f.activated_at, f.created_at), f.created_at LOOP
    C := a.doc_charges + a.rto_charges + a.hp_charges;
    P := a.finance_amount + CASE WHEN a.charges_financed THEN C ELSE 0 END;
    tot := P + CASE WHEN a.charges_financed THEN 0 ELSE C END;
    upfront_id := CASE WHEN a.payment_mode = 'cash' THEN cash_id ELSE bank_id END;
    INSERT INTO vouchers (voucher_no, voucher_type, branch_id, voucher_date, narration, total, finance_account_id, created_by, created_at)
    VALUES ('DV' || lpad(nextval('disbursement_voucher_seq')::text, 6, '0'), 'disbursement', a.branch_id, a.finance_date,
            'Finance disbursed on account ' || a.account_no, tot, a.id, a.created_by, COALESCE(a.activated_at, a.created_at))
    RETURNING id INTO vch;
    s := 1; INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit, finance_account_id) VALUES (vch, s, hp_id, P, 0, a.id);
    s := s + 1; INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit) VALUES (vch, s, bank_id, 0, a.finance_amount);
    IF NOT a.charges_financed AND C > 0 THEN s := s + 1; INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit) VALUES (vch, s, upfront_id, C, 0); END IF;
    IF a.doc_charges > 0 THEN s := s + 1; INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit) VALUES (vch, s, doc_id, 0, a.doc_charges); END IF;
    IF a.hp_charges  > 0 THEN s := s + 1; INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit) VALUES (vch, s, hpc_id, 0, a.hp_charges); END IF;
    IF a.rto_charges > 0 THEN s := s + 1; INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit) VALUES (vch, s, rto_id, 0, a.rto_charges); END IF;
  END LOOP;

  -- 2. Split every existing customer-receipt voucher into principal and interest, using the receipt's own allocations.
  --    The interest on an installment is recognised in proportion to what has been paid of it (exact when it is paid in full).
  FOR r IN SELECT v.id AS vid, v.receipt_id, rc.amount, rc.created_at AS rcat FROM vouchers v JOIN receipts rc ON rc.id = v.receipt_id WHERE v.voucher_type = 'collection' LOOP
    SELECT COALESCE(sum(round(((x.prior + x.amt) * x.ir)::numeric / x.iamt) - round((x.prior * x.ir)::numeric / x.iamt)), 0)::bigint INTO interest
      FROM (SELECT ra.amount AS amt, i.interest AS ir, i.amount AS iamt,
                   COALESCE((SELECT sum(ra2.amount) FROM receipt_allocations ra2 JOIN receipts r2 ON r2.id = ra2.receipt_id
                              WHERE ra2.installment_id = ra.installment_id AND r2.created_at < r.rcat AND (r2.reversed_at IS NULL OR r2.reversed_at > r.rcat)), 0) AS prior
              FROM receipt_allocations ra JOIN finance_installments i ON i.id = ra.installment_id WHERE ra.receipt_id = r.receipt_id) x;
    IF interest > 0 THEN
      principal := r.amount - interest;
      DELETE FROM voucher_lines WHERE voucher_id = r.vid AND seq = 2 RETURNING finance_account_id INTO vch;
      -- v now holds the finance account id of the removed receivable line (reused as a scratch variable)
      IF principal > 0 THEN
        INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit, finance_account_id) VALUES (r.vid, 2, hp_id, 0, principal, vch);
        INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit, finance_account_id) VALUES (r.vid, 3, int_id, 0, interest, vch);
      ELSE
        INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit, finance_account_id) VALUES (r.vid, 2, int_id, 0, interest, vch);
      END IF;
    END IF;
  END LOOP;
END $$;

-- Run the deferred balance checks on what was just written, then switch the guard back on.
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE voucher_lines ENABLE TRIGGER voucher_lines_guard_row;
