-- Uploaded documents and issued letters. Neither is ever deleted. A document that was attached by mistake is voided
-- (kept, hidden from normal lists, reason recorded). A letter is an immutable record of what was sent and the figures in it.
-- File bytes live in the database so that the ordinary backup covers them.

CREATE TABLE documents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id     uuid NOT NULL REFERENCES branches(id),
  entity_type   text NOT NULL CHECK (entity_type IN ('customer','vehicle','finance_account','recovery_case')),
  entity_id     uuid NOT NULL,
  category      text NOT NULL CHECK (category IN ('identity','address_proof','income_proof','rc_book','insurance','agreement','invoice','notice','photo','other')),
  title         text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  original_name text NOT NULL CHECK (length(original_name) BETWEEN 1 AND 200),
  mime_type     text NOT NULL CHECK (mime_type IN ('application/pdf','image/png','image/jpeg')),
  size_bytes    integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content       bytea NOT NULL,
  uploaded_by   uuid REFERENCES users(id),
  uploaded_at   timestamptz NOT NULL DEFAULT now(),
  voided_at     timestamptz,
  voided_by     uuid REFERENCES users(id),
  void_reason   text CHECK (void_reason IS NULL OR length(void_reason) BETWEEN 3 AND 300),
  CHECK ((voided_at IS NULL) = (void_reason IS NULL)),
  CHECK (length(content) = size_bytes)
);
CREATE INDEX documents_entity_idx ON documents (entity_type, entity_id, uploaded_at DESC);
CREATE INDEX documents_branch_idx ON documents (branch_id, uploaded_at DESC);

CREATE FUNCTION documents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL
       AND (NEW.id, NEW.branch_id, NEW.entity_type, NEW.entity_id, NEW.category, NEW.title, NEW.original_name, NEW.mime_type, NEW.size_bytes, NEW.sha256, NEW.content, NEW.uploaded_by, NEW.uploaded_at)
           IS NOT DISTINCT FROM (OLD.id, OLD.branch_id, OLD.entity_type, OLD.entity_id, OLD.category, OLD.title, OLD.original_name, OLD.mime_type, OLD.size_bytes, OLD.sha256, OLD.content, OLD.uploaded_by, OLD.uploaded_at) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'An uploaded document cannot be changed; it can only be voided once' USING ERRCODE = '23514';
  END IF;
  RAISE EXCEPTION 'An uploaded document cannot be deleted; void it instead' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER documents_guard_row BEFORE UPDATE OR DELETE ON documents FOR EACH ROW EXECUTE FUNCTION documents_guard();
CREATE TRIGGER documents_guard_truncate BEFORE TRUNCATE ON documents FOR EACH STATEMENT EXECUTE FUNCTION documents_guard();

CREATE SEQUENCE letter_no_seq START 1;

CREATE TABLE letters (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  letter_no   text NOT NULL UNIQUE,
  branch_id   uuid NOT NULL REFERENCES branches(id),
  account_id  uuid NOT NULL REFERENCES finance_accounts(id) ON DELETE RESTRICT,
  case_id     uuid REFERENCES recovery_cases(id) ON DELETE RESTRICT,
  letter_type text NOT NULL CHECK (letter_type IN ('demand_notice','repossession_notice','noc')),
  letter_date date NOT NULL,
  snapshot    jsonb NOT NULL,
  issued_by   uuid REFERENCES users(id),
  issued_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((letter_type = 'repossession_notice') = (case_id IS NOT NULL))
);
CREATE INDEX letters_branch_idx ON letters (branch_id, issued_at DESC);
CREATE INDEX letters_account_idx ON letters (account_id, issued_at DESC);

CREATE FUNCTION letters_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'An issued letter cannot be changed or deleted; issue a new one' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER letters_guard_row BEFORE UPDATE OR DELETE ON letters FOR EACH ROW EXECUTE FUNCTION letters_guard();
CREATE TRIGGER letters_guard_truncate BEFORE TRUNCATE ON letters FOR EACH STATEMENT EXECUTE FUNCTION letters_guard();
