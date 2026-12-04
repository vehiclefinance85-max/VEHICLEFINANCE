-- Idle timeout: a session that has not been used for SESSION_IDLE_MINUTES ends, even if its fixed lifetime has not.
ALTER TABLE sessions ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now();
