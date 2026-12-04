-- Two-step sign-in (time-based one-time codes, RFC 6238) with single-use backup codes.
-- The secret is encrypted at rest like the other sensitive fields. totp_last_step stops a code being used twice.
ALTER TABLE users
  ADD COLUMN totp_secret_enc  text,
  ADD COLUMN totp_enabled     boolean NOT NULL DEFAULT false,
  ADD COLUMN totp_enabled_at  timestamptz,
  ADD COLUMN totp_last_step   bigint,
  ADD CONSTRAINT users_totp_consistent CHECK (totp_enabled = false OR (totp_secret_enc IS NOT NULL AND totp_enabled_at IS NOT NULL));

-- Only a hash of each backup code is kept; a code works once.
CREATE TABLE user_backup_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash   text NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, code_hash)
);
CREATE INDEX user_backup_codes_user_idx ON user_backup_codes (user_id) WHERE used_at IS NULL;

-- Between the password and the second step the person holds only this short-lived, single-purpose challenge (no session yet).
CREATE TABLE login_challenges (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash  text NOT NULL UNIQUE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  attempts    integer NOT NULL DEFAULT 0,
  ip          text,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_challenges_expiry_idx ON login_challenges (expires_at);
