-- Hardening: revocable access tokens, DB-backed refresh grace, and refresh token reuse history

ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 0;

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS grace_refresh_token TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS grace_expires_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS session_token_history (
  token_hash TEXT PRIMARY KEY,
  session_id UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rotated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_session_token_history_user ON session_token_history (user_id);
CREATE INDEX IF NOT EXISTS idx_session_token_history_session ON session_token_history (session_id);

-- Enforce case-insensitive email uniqueness at the database level.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (lower(email));
