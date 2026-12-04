-- Receipts (installment collection). A receipt is never edited or deleted: a mistake is corrected by reversing it,
-- which restores the installments and keeps both records. The database enforces this, not just the API.

CREATE SEQUENCE receipt_no_seq START 1;

CREATE TABLE receipts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_no       text NOT NULL UNIQUE,
  branch_id        uuid NOT NULL REFERENCES branches(id),
  account_id       uuid NOT NULL REFERENCES finance_accounts(id) ON DELETE RESTRICT,
  customer_id      uuid NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  receipt_date     date NOT NULL,
  amount           bigint NOT NULL CHECK (amount > 0),
  payment_mode     text NOT NULL CHECK (payment_mode IN ('cash','cheque','ecs_nach','upi','bank_transfer')),
  bank_name        text,
  instrument_no    text,
  narration        text,
  book_id          uuid REFERENCES book_numbers(id),
  book_receipt_no  integer CHECK (book_receipt_no IS NULL OR book_receipt_no > 0),
  collected_by     uuid NOT NULL REFERENCES users(id),
  balance_after    bigint NOT NULL CHECK (balance_after >= 0),
  status           text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','reversed')),
  idempotency_key  uuid NOT NULL UNIQUE,
  reversed_at      timestamptz,
  reversed_by      uuid REFERENCES users(id),
  reversal_reason  text,
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((book_id IS NULL) = (book_receipt_no IS NULL)),
  CHECK ((status = 'reversed') = (reversed_at IS NOT NULL)),
  CHECK (status = 'posted' OR (reversal_reason IS NOT NULL AND reversed_by IS NOT NULL))
);
-- A reversed receipt keeps its book number: the number was used and cannot be issued again.
CREATE UNIQUE INDEX receipts_book_no_idx ON receipts (book_id, book_receipt_no) WHERE book_id IS NOT NULL;
-- The same cheque / reference cannot be posted twice for an account; after a reversal (e.g. a bounced cheque) it can.
CREATE UNIQUE INDEX receipts_instrument_idx ON receipts (account_id, payment_mode, lower(instrument_no)) WHERE instrument_no IS NOT NULL AND status = 'posted';
CREATE INDEX receipts_branch_date_idx ON receipts (branch_id, receipt_date DESC, created_at DESC);
CREATE INDEX receipts_account_idx ON receipts (account_id);
CREATE INDEX receipts_collector_idx ON receipts (collected_by, receipt_date);

CREATE TABLE receipt_allocations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id      uuid NOT NULL REFERENCES receipts(id) ON DELETE RESTRICT,
  installment_id  uuid NOT NULL REFERENCES finance_installments(id) ON DELETE RESTRICT,
  amount          bigint NOT NULL CHECK (amount > 0),
  UNIQUE (receipt_id, installment_id)
);
CREATE INDEX receipt_allocations_installment_idx ON receipt_allocations (installment_id);

-- ---- receipts: validate on insert, freeze afterwards
CREATE FUNCTION receipts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a record;
BEGIN
  IF TG_OP = 'TRUNCATE' OR TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Receipts cannot be deleted; reverse the receipt instead' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT branch_id, customer_id, status, finance_date INTO a FROM finance_accounts WHERE id = NEW.account_id;
    IF a.status IS NULL OR a.status NOT IN ('active','defaulted','seized') THEN
      RAISE EXCEPTION 'Receipts can only be taken on an active, defaulted or seized account' USING ERRCODE = '23514';
    END IF;
    IF a.branch_id <> NEW.branch_id OR a.customer_id <> NEW.customer_id THEN
      RAISE EXCEPTION 'Receipt does not match the account''s branch and customer' USING ERRCODE = '23514';
    END IF;
    IF NEW.receipt_date < a.finance_date THEN
      RAISE EXCEPTION 'Receipt date cannot be before the finance date' USING ERRCODE = '23514';
    END IF;
    IF NEW.status <> 'posted' THEN
      RAISE EXCEPTION 'A new receipt must be posted' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: the only change allowed is posted -> reversed with its reversal details.
  IF OLD.status <> 'posted' OR NEW.status <> 'reversed' THEN
    RAISE EXCEPTION 'A receipt can only be reversed, never edited' USING ERRCODE = '23514';
  END IF;
  IF (NEW.receipt_no, NEW.branch_id, NEW.account_id, NEW.customer_id, NEW.receipt_date, NEW.amount, NEW.payment_mode, NEW.bank_name, NEW.instrument_no,
      NEW.narration, NEW.book_id, NEW.book_receipt_no, NEW.collected_by, NEW.balance_after, NEW.idempotency_key, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.receipt_no, OLD.branch_id, OLD.account_id, OLD.customer_id, OLD.receipt_date, OLD.amount, OLD.payment_mode, OLD.bank_name, OLD.instrument_no,
      OLD.narration, OLD.book_id, OLD.book_receipt_no, OLD.collected_by, OLD.balance_after, OLD.idempotency_key, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'A receipt can only be reversed, never edited' USING ERRCODE = '23514';
  END IF;
  IF (SELECT status FROM finance_accounts WHERE id = OLD.account_id) = 'closed' THEN
    RAISE EXCEPTION 'A receipt on a closed account cannot be reversed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER receipts_guard_row BEFORE INSERT OR UPDATE OR DELETE ON receipts FOR EACH ROW EXECUTE FUNCTION receipts_guard();
CREATE TRIGGER receipts_guard_truncate BEFORE TRUNCATE ON receipts FOR EACH STATEMENT EXECUTE FUNCTION receipts_guard();

-- ---- reversal gives the money back to the installments
CREATE FUNCTION receipts_reverse_apply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE finance_installments i SET paid_amount = i.paid_amount - a.amount
    FROM receipt_allocations a WHERE a.receipt_id = NEW.id AND i.id = a.installment_id;
  RETURN NULL;
END $$;
CREATE TRIGGER receipts_after_reverse AFTER UPDATE ON receipts FOR EACH ROW WHEN (OLD.status = 'posted' AND NEW.status = 'reversed')
  EXECUTE FUNCTION receipts_reverse_apply();

-- ---- allocations: append-only, must belong to the receipt's account; they move paid_amount
CREATE FUNCTION allocations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record; inst_account uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Receipt allocations cannot be changed' USING ERRCODE = '23514';
  END IF;
  SELECT account_id, status INTO r FROM receipts WHERE id = NEW.receipt_id;
  SELECT account_id INTO inst_account FROM finance_installments WHERE id = NEW.installment_id;
  IF r.status IS DISTINCT FROM 'posted' THEN
    RAISE EXCEPTION 'Allocations can only be added to a posted receipt' USING ERRCODE = '23514';
  END IF;
  IF inst_account IS DISTINCT FROM r.account_id THEN
    RAISE EXCEPTION 'Installment does not belong to the receipt''s account' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER allocations_guard_row BEFORE INSERT OR UPDATE OR DELETE ON receipt_allocations FOR EACH ROW EXECUTE FUNCTION allocations_guard();
CREATE TRIGGER allocations_guard_truncate BEFORE TRUNCATE ON receipt_allocations FOR EACH STATEMENT EXECUTE FUNCTION allocations_guard();

CREATE FUNCTION allocations_apply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE finance_installments SET paid_amount = paid_amount + NEW.amount WHERE id = NEW.installment_id;
  RETURN NULL;
END $$;
CREATE TRIGGER allocations_after_insert AFTER INSERT ON receipt_allocations FOR EACH ROW EXECUTE FUNCTION allocations_apply();

-- ---- at commit, a receipt's allocations must add up to its amount exactly
CREATE FUNCTION receipts_totals_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE total bigint;
BEGIN
  SELECT COALESCE(sum(amount), 0) INTO total FROM receipt_allocations WHERE receipt_id = NEW.id;
  IF total <> NEW.amount THEN
    RAISE EXCEPTION 'Receipt allocations (%) do not add up to the receipt amount (%)', total, NEW.amount USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER receipts_totals AFTER INSERT ON receipts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION receipts_totals_check();

-- paid_amount can no longer be set by hand on installments of a live account: it must equal the posted allocations.
-- (Checked by tests and by the consistency query in the README; kept as a query rather than a trigger so that
-- reversal, which touches two tables, stays a single simple step.)
