-- Customers and guarantors. Identity numbers are stored encrypted; only a blind index and the last 4
-- characters are kept in clear, for duplicate detection and masked display.

CREATE SEQUENCE customer_no_seq START 1;

CREATE TABLE customers (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id           uuid NOT NULL REFERENCES branches(id),
  customer_no         text NOT NULL UNIQUE,
  party_type          text NOT NULL CHECK (party_type IN ('individual','proprietorship','partnership','company')),
  party_name          text NOT NULL,
  relation_name       text,
  dob                 date,
  occupation          text,
  gender              text CHECK (gender IN ('male','female','other')),
  door_no             text,
  street              text,
  village_town        text NOT NULL,
  mandal              text,
  district            text NOT NULL,
  state               text NOT NULL,
  pin_code            text NOT NULL CHECK (pin_code ~ '^[1-9][0-9]{5}$'),
  phone_residential   text,
  phone_office        text,
  mobile              text NOT NULL CHECK (mobile ~ '^[6-9][0-9]{9}$'),

  aadhaar_enc         text,
  aadhaar_idx         text,
  aadhaar_last4       text,
  pan_enc             text,
  pan_idx             text,
  pan_last4           text,
  other_kyc_type      text CHECK (other_kyc_type IN ('voter_id','driving_licence','passport','ration_card','other')),
  other_kyc_enc       text,
  other_kyc_idx       text,
  other_kyc_last4     text,

  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_by          uuid REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  CHECK ((aadhaar_enc IS NULL) = (aadhaar_idx IS NULL)),
  CHECK ((pan_enc IS NULL) = (pan_idx IS NULL)),
  CHECK ((other_kyc_enc IS NULL) = (other_kyc_idx IS NULL)),
  CHECK (aadhaar_enc IS NOT NULL OR pan_enc IS NOT NULL OR other_kyc_enc IS NOT NULL)
);

-- One customer record per identity document, company-wide. Prevents the same person being registered twice.
CREATE UNIQUE INDEX customers_aadhaar_idx ON customers (aadhaar_idx) WHERE aadhaar_idx IS NOT NULL;
CREATE UNIQUE INDEX customers_pan_idx ON customers (pan_idx) WHERE pan_idx IS NOT NULL;
CREATE UNIQUE INDEX customers_other_kyc_idx ON customers (other_kyc_type, other_kyc_idx) WHERE other_kyc_idx IS NOT NULL;

CREATE INDEX customers_branch_idx ON customers (branch_id, created_at DESC);
CREATE INDEX customers_mobile_idx ON customers (mobile);
CREATE INDEX customers_name_idx ON customers (lower(party_name));

CREATE TABLE guarantors (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name          text NOT NULL,
  relationship  text,
  occupation    text,
  address       text,
  mobile        text NOT NULL CHECK (mobile ~ '^[6-9][0-9]{9}$'),
  id_type       text CHECK (id_type IN ('aadhaar','pan','voter_id','driving_licence','passport','ration_card','other')),
  id_enc        text,
  id_last4      text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((id_type IS NULL) = (id_enc IS NULL))
);
CREATE INDEX guarantors_customer_idx ON guarantors (customer_id);
