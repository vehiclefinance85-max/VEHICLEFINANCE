-- Finance accounts and their installment schedules.
-- Money is stored as integer paise (bigint). Once an account leaves 'pending' the database itself refuses
-- changes to its financial terms and schedule: corrections must go through reversal/adjustment workflows,
-- not edits. 'Overdue' is derived at read time and is not a stored status.

CREATE TABLE interest_methods (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  is_active   boolean NOT NULL DEFAULT true
);
INSERT INTO interest_methods (code, name, description) VALUES
  ('flat', 'Flat rate', 'Interest on the original amount for the whole term; equal installments.'),
  ('reducing_balance', 'Reducing balance', 'Interest each period on the balance still owed; equal installments (EMI).');

CREATE SEQUENCE finance_account_no_seq START 1;

CREATE TABLE finance_accounts (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_no              text NOT NULL UNIQUE,
  branch_id               uuid NOT NULL REFERENCES branches(id),
  customer_id             uuid NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  vehicle_id              uuid NOT NULL REFERENCES vehicles(id) ON DELETE RESTRICT,
  finance_date            date NOT NULL,
  initial_payment         bigint NOT NULL DEFAULT 0 CHECK (initial_payment >= 0),
  down_payment            bigint NOT NULL DEFAULT 0 CHECK (down_payment >= 0),
  finance_amount          bigint NOT NULL CHECK (finance_amount > 0),
  doc_charges             bigint NOT NULL DEFAULT 0 CHECK (doc_charges >= 0),
  rto_charges             bigint NOT NULL DEFAULT 0 CHECK (rto_charges >= 0),
  hp_charges              bigint NOT NULL DEFAULT 0 CHECK (hp_charges >= 0),
  charges_financed        boolean NOT NULL DEFAULT false,
  interest_rate_milli     integer NOT NULL CHECK (interest_rate_milli BETWEEN 0 AND 60000),
  interest_method         text NOT NULL REFERENCES interest_methods(code),
  frequency               text NOT NULL CHECK (frequency IN ('monthly','fortnightly','weekly')),
  installment_count       integer NOT NULL CHECK (installment_count BETWEEN 1 AND 360),
  emi                     bigint NOT NULL CHECK (emi >= 0),
  first_installment_date  date NOT NULL,
  last_installment_date   date NOT NULL,
  total_interest          bigint NOT NULL CHECK (total_interest >= 0),
  total_payable           bigint NOT NULL CHECK (total_payable > 0),
  payment_mode            text NOT NULL CHECK (payment_mode IN ('cash','cheque','ecs_nach','upi','bank_transfer')),
  bank_name               text,
  bank_ifsc               text CHECK (bank_ifsc IS NULL OR bank_ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  bank_account_enc        text,
  bank_account_last4      text,
  remarks                 text,
  finance_officer_id      uuid REFERENCES users(id),
  status                  text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','closed','defaulted','seized')),
  created_by              uuid REFERENCES users(id),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  activated_at            timestamptz,
  closed_at               timestamptz,
  CHECK (first_installment_date >= finance_date),
  CHECK (last_installment_date >= first_installment_date),
  CHECK (total_payable >= finance_amount)
);

-- A vehicle can be in only one open (not closed) account at a time.
CREATE UNIQUE INDEX finance_accounts_open_vehicle_idx ON finance_accounts (vehicle_id) WHERE status <> 'closed';
CREATE INDEX finance_accounts_branch_idx ON finance_accounts (branch_id, created_at DESC);
CREATE INDEX finance_accounts_customer_idx ON finance_accounts (customer_id);
CREATE INDEX finance_accounts_status_idx ON finance_accounts (branch_id, status);

CREATE TABLE finance_installments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   uuid NOT NULL REFERENCES finance_accounts(id) ON DELETE RESTRICT,
  seq          integer NOT NULL CHECK (seq >= 1),
  due_date     date NOT NULL,
  principal    bigint NOT NULL CHECK (principal >= 0),
  interest     bigint NOT NULL CHECK (interest >= 0),
  amount       bigint NOT NULL,
  -- Only receipts (Phase 8) change this column.
  paid_amount  bigint NOT NULL DEFAULT 0,
  UNIQUE (account_id, seq),
  CHECK (amount = principal + interest),
  CHECK (paid_amount >= 0 AND paid_amount <= amount)
);
CREATE INDEX finance_installments_due_idx ON finance_installments (due_date) WHERE paid_amount < amount;

CREATE TABLE finance_status_history (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES finance_accounts(id) ON DELETE RESTRICT,
  from_status text,
  to_status   text NOT NULL,
  reason      text,
  changed_by  uuid REFERENCES users(id),
  changed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX finance_status_history_idx ON finance_status_history (account_id, changed_at);

-- History is append-only.
CREATE FUNCTION finance_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'finance_status_history is append-only' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER finance_history_no_update BEFORE UPDATE OR DELETE ON finance_status_history
  FOR EACH ROW EXECUTE FUNCTION finance_history_guard();
CREATE TRIGGER finance_history_no_truncate BEFORE TRUNCATE ON finance_status_history
  FOR EACH STATEMENT EXECUTE FUNCTION finance_history_guard();

-- Financial terms are frozen once an account is no longer pending. The activation step additionally proves the
-- stored schedule adds up to the stated totals, so an account cannot go live with an inconsistent schedule.
CREATE FUNCTION finance_account_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  n int; sp bigint; sa bigint; basis bigint;
BEGIN
  IF OLD.status <> 'pending' THEN
    IF (NEW.customer_id, NEW.vehicle_id, NEW.branch_id, NEW.account_no, NEW.finance_date, NEW.initial_payment, NEW.down_payment,
        NEW.finance_amount, NEW.doc_charges, NEW.rto_charges, NEW.hp_charges, NEW.charges_financed, NEW.interest_rate_milli,
        NEW.interest_method, NEW.frequency, NEW.installment_count, NEW.emi, NEW.first_installment_date, NEW.last_installment_date,
        NEW.total_interest, NEW.total_payable)
       IS DISTINCT FROM
       (OLD.customer_id, OLD.vehicle_id, OLD.branch_id, OLD.account_no, OLD.finance_date, OLD.initial_payment, OLD.down_payment,
        OLD.finance_amount, OLD.doc_charges, OLD.rto_charges, OLD.hp_charges, OLD.charges_financed, OLD.interest_rate_milli,
        OLD.interest_method, OLD.frequency, OLD.installment_count, OLD.emi, OLD.first_installment_date, OLD.last_installment_date,
        OLD.total_interest, OLD.total_payable) THEN
      RAISE EXCEPTION 'Financial terms cannot be changed once the account has left Pending' USING ERRCODE = '23514';
    END IF;
    IF OLD.status = 'closed' AND NEW.status <> 'closed' THEN
      RAISE EXCEPTION 'A closed account cannot be reopened' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF OLD.status = 'pending' AND NEW.status = 'active' THEN
    SELECT count(*), COALESCE(sum(principal),0), COALESCE(sum(amount),0) INTO n, sp, sa
      FROM finance_installments WHERE account_id = NEW.id;
    basis := NEW.finance_amount;
    IF NEW.charges_financed THEN basis := basis + NEW.doc_charges + NEW.rto_charges + NEW.hp_charges; END IF;
    IF n <> NEW.installment_count OR sp <> basis OR sa <> NEW.total_payable THEN
      RAISE EXCEPTION 'Installment schedule does not match the account terms' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_accounts_guard BEFORE UPDATE ON finance_accounts
  FOR EACH ROW EXECUTE FUNCTION finance_account_guard();

-- The schedule's dates, principal and interest are frozen once the parent account is not pending; installments can
-- never be deleted or added after that. paid_amount stays writable for receipts.
CREATE FUNCTION finance_installment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM finance_accounts WHERE id = COALESCE(NEW.account_id, OLD.account_id);
  IF TG_OP = 'INSERT' THEN
    IF st <> 'pending' THEN RAISE EXCEPTION 'Cannot add installments to an account that is not Pending' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF st IS NOT NULL AND st <> 'pending' THEN RAISE EXCEPTION 'Cannot delete installments of an account that is not Pending' USING ERRCODE = '23514'; END IF;
    RETURN OLD;
  END IF;
  IF st <> 'pending' AND (NEW.account_id, NEW.seq, NEW.due_date, NEW.principal, NEW.interest, NEW.amount)
      IS DISTINCT FROM (OLD.account_id, OLD.seq, OLD.due_date, OLD.principal, OLD.interest, OLD.amount) THEN
    RAISE EXCEPTION 'The installment schedule cannot be changed once the account has left Pending' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_installments_guard BEFORE INSERT OR UPDATE OR DELETE ON finance_installments
  FOR EACH ROW EXECUTE FUNCTION finance_installment_guard();
