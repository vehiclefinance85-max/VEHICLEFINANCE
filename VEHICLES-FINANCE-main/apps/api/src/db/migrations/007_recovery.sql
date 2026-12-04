-- Vehicle recovery (seizing). Cases are never deleted: a case that ends is Released or Settled, and every step is
-- kept in an append-only event history.

CREATE SEQUENCE recovery_case_no_seq START 1;

CREATE TABLE recovery_cases (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_no                  text NOT NULL UNIQUE,
  branch_id                uuid NOT NULL REFERENCES branches(id),
  account_id               uuid NOT NULL REFERENCES finance_accounts(id) ON DELETE RESTRICT,
  status                   text NOT NULL DEFAULT 'notice_issued'
                           CHECK (status IN ('notice_issued','recovery_pending','seized','in_yard','released','auctioned','settled')),
  notice_date              date NOT NULL,
  reason                   text NOT NULL,
  recovery_officer_id      uuid REFERENCES users(id),
  vehicle_location         text,
  remarks                  text,
  outstanding_at_notice    bigint NOT NULL CHECK (outstanding_at_notice >= 0),
  overdue_at_notice        bigint NOT NULL CHECK (overdue_at_notice >= 0),
  overdue_count_at_notice  integer NOT NULL CHECK (overdue_count_at_notice >= 0),
  seized_date              date,
  yard_name                text,
  yard_in_date             date,
  released_date            date,
  auction_date             date,
  auction_amount           bigint CHECK (auction_amount IS NULL OR auction_amount > 0),
  settled_date             date,
  settlement_amount        bigint CHECK (settlement_amount IS NULL OR settlement_amount >= 0),
  created_by               uuid REFERENCES users(id),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX recovery_open_account_idx ON recovery_cases (account_id) WHERE status NOT IN ('released','settled');
CREATE INDEX recovery_branch_idx ON recovery_cases (branch_id, created_at DESC);
CREATE INDEX recovery_account_idx ON recovery_cases (account_id);

CREATE TABLE recovery_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id     uuid NOT NULL REFERENCES recovery_cases(id) ON DELETE RESTRICT,
  from_status text,
  to_status   text NOT NULL,
  event_date  date NOT NULL,
  note        text,
  location    text,
  amount      bigint,
  by_user     uuid REFERENCES users(id),
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recovery_events_idx ON recovery_events (case_id, at);

CREATE FUNCTION recovery_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'recovery_events' THEN
    RAISE EXCEPTION 'recovery_events is append-only' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Recovery cases cannot be deleted; release or settle the case instead' USING ERRCODE = '23514';
  END IF;
  IF OLD.status IN ('released','settled') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'A closed recovery case cannot be reopened' USING ERRCODE = '23514';
  END IF;
  IF (NEW.account_id, NEW.case_no, NEW.branch_id, NEW.notice_date, NEW.outstanding_at_notice, NEW.overdue_at_notice, NEW.overdue_count_at_notice)
     IS DISTINCT FROM (OLD.account_id, OLD.case_no, OLD.branch_id, OLD.notice_date, OLD.outstanding_at_notice, OLD.overdue_at_notice, OLD.overdue_count_at_notice) THEN
    RAISE EXCEPTION 'The notice details of a recovery case cannot be changed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER recovery_cases_guard BEFORE UPDATE OR DELETE ON recovery_cases FOR EACH ROW EXECUTE FUNCTION recovery_guard();
CREATE TRIGGER recovery_events_guard BEFORE UPDATE OR DELETE ON recovery_events FOR EACH ROW EXECUTE FUNCTION recovery_guard();
CREATE TRIGGER recovery_events_truncate BEFORE TRUNCATE ON recovery_events FOR EACH STATEMENT EXECUTE FUNCTION recovery_guard();
