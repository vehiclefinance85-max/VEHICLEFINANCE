-- Company profile: one row, shown on the sidebar, printed receipts and vouchers, and report headings.
CREATE TABLE company_settings (
  id             boolean PRIMARY KEY DEFAULT true CHECK (id),
  company_name   text NOT NULL DEFAULT '' CHECK (length(company_name) <= 100),
  address        text NOT NULL DEFAULT '' CHECK (length(address) <= 300),
  phone          text NOT NULL DEFAULT '' CHECK (length(phone) <= 30),
  email          text NOT NULL DEFAULT '' CHECK (length(email) <= 120),
  receipt_footer text NOT NULL DEFAULT '' CHECK (length(receipt_footer) <= 200),
  updated_by     uuid REFERENCES users(id),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
INSERT INTO company_settings (id) VALUES (true);

CREATE FUNCTION company_settings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'The company profile is a single record; it can be edited but not deleted' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER company_settings_no_delete BEFORE DELETE ON company_settings FOR EACH ROW EXECUTE FUNCTION company_settings_guard();
CREATE TRIGGER company_settings_no_truncate BEFORE TRUNCATE ON company_settings FOR EACH STATEMENT EXECUTE FUNCTION company_settings_guard();
