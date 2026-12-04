-- Opening balances, year-end closing and the period lock.
-- An opening-balance voucher carries a branch's balances at the start of its books. A year-end closing voucher moves the year's
-- profit or loss into Retained Earnings so income and expense accounts start the next year at nil. Once a year is closed,
-- nothing dated inside it can be posted or reversed until the closing is reopened (with a reason, by an administrator).

ALTER TABLE vouchers DROP CONSTRAINT vouchers_voucher_type_check;
ALTER TABLE vouchers ADD CONSTRAINT vouchers_voucher_type_check
  CHECK (voucher_type IN ('payment','receipt','journal','contra','collection','opening','closing'));

ALTER TABLE ledger_accounts DROP CONSTRAINT ledger_accounts_system_key_check;
ALTER TABLE ledger_accounts ADD CONSTRAINT ledger_accounts_system_key_check
  CHECK (system_key IN ('cash','bank','hp_receivable','retained_earnings'));
INSERT INTO ledger_accounts (code, name, nature, kind, system_key)
  VALUES ('RETAINED', 'Retained Earnings', 'capital', 'general', 'retained_earnings');

CREATE SEQUENCE opening_voucher_seq START 1;
CREATE SEQUENCE closing_voucher_seq START 1;

-- At most one opening-balance voucher stands in a branch at a time; a wrong one is reversed and entered again.
CREATE UNIQUE INDEX vouchers_one_opening_idx ON vouchers (branch_id) WHERE voucher_type = 'opening' AND status = 'posted';

CREATE TABLE year_closures (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id      uuid NOT NULL REFERENCES branches(id),
  fy_start       integer NOT NULL CHECK (fy_start BETWEEN 2000 AND 2100),   -- 2026 means 1 Apr 2026 to 31 Mar 2027
  closed_through date NOT NULL,
  voucher_id     uuid REFERENCES vouchers(id) ON DELETE RESTRICT,           -- null when the year had no income or expense to move
  net_profit     bigint NOT NULL,                                           -- negative for a loss
  closed_by      uuid REFERENCES users(id),
  closed_at      timestamptz NOT NULL DEFAULT now(),
  reopened_at    timestamptz,
  reopened_by    uuid REFERENCES users(id),
  reopen_reason  text CHECK (reopen_reason IS NULL OR length(reopen_reason) BETWEEN 3 AND 300),
  CHECK (closed_through = make_date(fy_start + 1, 3, 31)),
  CHECK ((reopened_at IS NULL) = (reopen_reason IS NULL))
);
CREATE UNIQUE INDEX year_closures_open_idx ON year_closures (branch_id, fy_start) WHERE reopened_at IS NULL;

CREATE FUNCTION year_closures_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.reopened_at IS NULL AND NEW.reopened_at IS NOT NULL
     AND (NEW.id, NEW.branch_id, NEW.fy_start, NEW.closed_through, NEW.voucher_id, NEW.net_profit, NEW.closed_by, NEW.closed_at)
         IS NOT DISTINCT FROM (OLD.id, OLD.branch_id, OLD.fy_start, OLD.closed_through, OLD.voucher_id, OLD.net_profit, OLD.closed_by, OLD.closed_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A year closing can only be reopened, once; it cannot be changed or deleted' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER year_closures_guard_row BEFORE UPDATE OR DELETE ON year_closures FOR EACH ROW EXECUTE FUNCTION year_closures_guard();
CREATE TRIGGER year_closures_guard_truncate BEFORE TRUNCATE ON year_closures FOR EACH STATEMENT EXECUTE FUNCTION year_closures_guard();

-- The lock itself, enforced by the database so no route can forget it.
CREATE FUNCTION vouchers_period_lock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE locked integer;
BEGIN
  IF NEW.voucher_type = 'closing' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NOT (OLD.status = 'posted' AND NEW.status = 'reversed') THEN RETURN NEW; END IF;
  SELECT fy_start INTO locked FROM year_closures
   WHERE branch_id = NEW.branch_id AND reopened_at IS NULL AND NEW.voucher_date <= closed_through LIMIT 1;
  IF locked IS NOT NULL THEN
    RAISE EXCEPTION 'The financial year %-% is closed for this branch', locked, lpad(((locked + 1) % 100)::text, 2, '0') USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vouchers_period_lock_row BEFORE INSERT OR UPDATE ON vouchers FOR EACH ROW EXECUTE FUNCTION vouchers_period_lock();
