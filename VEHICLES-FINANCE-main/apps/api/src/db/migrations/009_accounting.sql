-- Accounting: chart of accounts (ledger accounts), vouchers and their debit/credit lines.
-- Money is integer paise. Every voucher balances (enforced at commit by the database), vouchers and their lines can never be
-- edited or deleted, and a wrong voucher is reversed with a reason: it stays on record and drops out of every balance.

CREATE TABLE ledger_accounts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 100),
  nature      text NOT NULL CHECK (nature IN ('asset','liability','capital','income','expense')),
  -- 'cash' and 'bank' accounts feed the Cash Book and Bank Book and are the only accounts a Contra entry may use.
  kind        text NOT NULL DEFAULT 'general' CHECK (kind IN ('general','cash','bank')),
  -- Accounts the application itself posts to. They cannot be deleted, deactivated or re-typed.
  system_key  text UNIQUE CHECK (system_key IN ('cash','bank','hp_receivable')),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'general' OR nature = 'asset')
);
CREATE UNIQUE INDEX ledger_accounts_name_idx ON ledger_accounts (lower(btrim(name)));

CREATE FUNCTION ledger_accounts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.system_key IS NOT NULL THEN RAISE EXCEPTION 'System accounts cannot be deleted' USING ERRCODE = '23514'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.system_key IS NOT NULL AND (NEW.system_key IS DISTINCT FROM OLD.system_key OR NEW.nature <> OLD.nature OR NEW.kind <> OLD.kind OR NEW.status <> 'active') THEN
    RAISE EXCEPTION 'A system account cannot be re-typed or made inactive' USING ERRCODE = '23514';
  END IF;
  -- Once postings exist the nature and kind are part of what the numbers mean.
  IF (NEW.nature <> OLD.nature OR NEW.kind <> OLD.kind) AND EXISTS (SELECT 1 FROM voucher_lines WHERE account_id = OLD.id) THEN
    RAISE EXCEPTION 'The type of an account that has entries cannot be changed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE SEQUENCE payment_voucher_seq START 1;
CREATE SEQUENCE receipt_voucher_seq START 1;
CREATE SEQUENCE journal_voucher_seq START 1;
CREATE SEQUENCE contra_voucher_seq START 1;

CREATE TABLE vouchers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_no      text NOT NULL UNIQUE,
  -- 'collection' vouchers are posted by the application for each customer receipt (voucher_no = receipt no).
  voucher_type    text NOT NULL CHECK (voucher_type IN ('payment','receipt','journal','contra','collection')),
  branch_id       uuid NOT NULL REFERENCES branches(id),
  voucher_date    date NOT NULL,
  narration       text,
  total           bigint NOT NULL CHECK (total > 0),
  receipt_id      uuid UNIQUE REFERENCES receipts(id) ON DELETE RESTRICT,
  idempotency_key uuid UNIQUE,
  status          text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','reversed')),
  reversal_reason text,
  reversed_at     timestamptz,
  reversed_by     uuid REFERENCES users(id),
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((voucher_type = 'collection') = (receipt_id IS NOT NULL)),
  CHECK ((status = 'reversed') = (reversal_reason IS NOT NULL AND reversed_at IS NOT NULL))
);
CREATE INDEX vouchers_branch_date_idx ON vouchers (branch_id, voucher_date DESC, voucher_no);
CREATE INDEX vouchers_type_idx ON vouchers (branch_id, voucher_type, voucher_date DESC);

CREATE TABLE voucher_lines (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_id         uuid NOT NULL REFERENCES vouchers(id) ON DELETE RESTRICT,
  seq                integer NOT NULL CHECK (seq >= 1),
  account_id         uuid NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
  debit              bigint NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit             bigint NOT NULL DEFAULT 0 CHECK (credit >= 0),
  -- Set on customer lines (hire-purchase receivable) so the customer ledger can be traced to the books.
  finance_account_id uuid REFERENCES finance_accounts(id) ON DELETE RESTRICT,
  narration          text,
  UNIQUE (voucher_id, seq),
  CHECK ((debit > 0) <> (credit > 0))
);
CREATE INDEX voucher_lines_account_idx ON voucher_lines (account_id);

CREATE FUNCTION vouchers_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'Vouchers cannot be deleted; reverse the voucher instead' USING ERRCODE = '23514'; END IF;
  IF OLD.status = 'posted' AND NEW.status = 'reversed' AND
     (NEW.voucher_no, NEW.voucher_type, NEW.branch_id, NEW.voucher_date, NEW.narration, NEW.total, NEW.receipt_id, NEW.idempotency_key, NEW.created_by, NEW.created_at)
     IS NOT DISTINCT FROM
     (OLD.voucher_no, OLD.voucher_type, OLD.branch_id, OLD.voucher_date, OLD.narration, OLD.total, OLD.receipt_id, OLD.idempotency_key, OLD.created_by, OLD.created_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A voucher can only be reversed, not changed' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER vouchers_guard_row BEFORE UPDATE OR DELETE ON vouchers FOR EACH ROW EXECUTE FUNCTION vouchers_guard();
CREATE TRIGGER vouchers_guard_truncate BEFORE TRUNCATE ON vouchers FOR EACH STATEMENT EXECUTE FUNCTION vouchers_guard();

-- Lines may only be written in the same transaction that created their voucher, and never changed afterwards.
CREATE FUNCTION voucher_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE vx bigint;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Voucher lines cannot be changed or deleted' USING ERRCODE = '23514'; END IF;
  SELECT xmin::text::bigint INTO vx FROM vouchers WHERE id = NEW.voucher_id;
  IF vx IS DISTINCT FROM (txid_current() % 4294967296) THEN
    RAISE EXCEPTION 'Lines cannot be added to a voucher that has already been posted' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER voucher_lines_guard_row BEFORE INSERT OR UPDATE OR DELETE ON voucher_lines FOR EACH ROW EXECUTE FUNCTION voucher_lines_guard();
CREATE TRIGGER voucher_lines_guard_truncate BEFORE TRUNCATE ON voucher_lines FOR EACH STATEMENT EXECUTE FUNCTION voucher_lines_guard();

-- At commit every voucher must have at least two lines, debits equal credits, and both equal the stored total.
CREATE FUNCTION vouchers_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE vid uuid; n int; d bigint; c bigint; t bigint;
BEGIN
  IF TG_TABLE_NAME = 'vouchers' THEN vid := NEW.id; ELSE vid := NEW.voucher_id; END IF;
  SELECT count(*), COALESCE(sum(debit),0), COALESCE(sum(credit),0) INTO n, d, c FROM voucher_lines WHERE voucher_id = vid;
  SELECT total INTO t FROM vouchers WHERE id = vid;
  IF n < 2 OR d <> c OR d <> t THEN
    RAISE EXCEPTION 'Voucher does not balance: debits %, credits %, total %', d, c, t USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER vouchers_balanced_v AFTER INSERT ON vouchers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION vouchers_balanced();
CREATE CONSTRAINT TRIGGER vouchers_balanced_l AFTER INSERT ON voucher_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION vouchers_balanced();

CREATE TRIGGER ledger_accounts_guard_row BEFORE UPDATE OR DELETE ON ledger_accounts FOR EACH ROW EXECUTE FUNCTION ledger_accounts_guard();

-- Starting chart of accounts. The three system accounts are used by the application; the others are ordinary accounts that
-- can be renamed, added to or made inactive from Account Master.
INSERT INTO ledger_accounts (code, name, nature, kind, system_key) VALUES
  ('CASH',  'Cash in Hand',            'asset', 'cash', 'cash'),
  ('BANK',  'Bank Account',            'asset', 'bank', 'bank'),
  ('HPREC', 'Hire Purchase Receivable','asset', 'general', 'hp_receivable');
INSERT INTO ledger_accounts (code, name, nature) VALUES
  ('CAPITAL',   'Capital Account',            'capital'),
  ('INT-INC',   'Interest Income',            'income'),
  ('DOC-INC',   'Documentation Charges Income','income'),
  ('OFFICE-EXP','Office Expenses',            'expense'),
  ('SALARY-EXP','Salaries',                   'expense'),
  ('RENT-EXP',  'Rent',                       'expense'),
  ('CREDITORS', 'Sundry Creditors',           'liability');

-- Receipts taken before this migration are brought into the books: Dr cash (or bank) / Cr hire purchase receivable.
DO $$
DECLARE r record; vid uuid; cash_id uuid; bank_id uuid; hp_id uuid;
BEGIN
  SELECT id INTO cash_id FROM ledger_accounts WHERE system_key = 'cash';
  SELECT id INTO bank_id FROM ledger_accounts WHERE system_key = 'bank';
  SELECT id INTO hp_id   FROM ledger_accounts WHERE system_key = 'hp_receivable';
  FOR r IN SELECT * FROM receipts ORDER BY created_at LOOP
    INSERT INTO vouchers (voucher_no, voucher_type, branch_id, voucher_date, narration, total, receipt_id, status, reversal_reason, reversed_at, reversed_by, created_by, created_at)
    VALUES (r.receipt_no, 'collection', r.branch_id, r.receipt_date, 'Receipt ' || r.receipt_no, r.amount, r.id, r.status, r.reversal_reason, r.reversed_at, r.reversed_by, r.created_by, r.created_at)
    RETURNING id INTO vid;
    INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit) VALUES (vid, 1, CASE WHEN r.payment_mode = 'cash' THEN cash_id ELSE bank_id END, r.amount, 0);
    INSERT INTO voucher_lines (voucher_id, seq, account_id, debit, credit, finance_account_id) VALUES (vid, 2, hp_id, 0, r.amount, r.account_id);
  END LOOP;
END $$;
