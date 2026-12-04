-- Vehicles. Registration, engine and chassis numbers are unique company-wide so one vehicle can never be
-- financed twice by mistake. Customer and dealer links are RESTRICT: referenced records cannot be deleted.

CREATE SEQUENCE vehicle_no_seq START 1;

CREATE TABLE vehicles (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id           uuid NOT NULL REFERENCES branches(id),
  vehicle_no          text NOT NULL UNIQUE,
  customer_id         uuid REFERENCES customers(id) ON DELETE RESTRICT,
  dealer_id           uuid REFERENCES dealers(id) ON DELETE RESTRICT,
  category            text NOT NULL CHECK (category IN ('two_wheeler','three_wheeler','car','lcv','hcv','tractor','other')),
  manufacturer        text NOT NULL,
  model               text NOT NULL,
  wheels              smallint NOT NULL CHECK (wheels BETWEEN 2 AND 18),
  vehicle_type        text NOT NULL CHECK (vehicle_type IN ('transport','non_transport')),
  condition           text NOT NULL CHECK (condition IN ('new','used')),
  registration_no     text CHECK (registration_no IS NULL OR registration_no ~ '^([A-Z]{2}[0-9]{1,2}[A-Z]{1,3}[0-9]{1,4}|[0-9]{2}BH[0-9]{4}[A-Z]{1,2})$'),
  engine_no           text NOT NULL CHECK (engine_no ~ '^[A-Z0-9]{5,25}$'),
  chassis_no          text NOT NULL CHECK (chassis_no ~ '^[A-Z0-9]{5,25}$'),
  insurance_due_date  date,
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_by          uuid REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX vehicles_registration_idx ON vehicles (registration_no) WHERE registration_no IS NOT NULL;
CREATE UNIQUE INDEX vehicles_engine_idx ON vehicles (engine_no);
CREATE UNIQUE INDEX vehicles_chassis_idx ON vehicles (chassis_no);

CREATE INDEX vehicles_branch_idx ON vehicles (branch_id, created_at DESC);
CREATE INDEX vehicles_customer_idx ON vehicles (customer_id);
CREATE INDEX vehicles_insurance_idx ON vehicles (branch_id, insurance_due_date) WHERE insurance_due_date IS NOT NULL;
