-- Account profile (username, opaque v2 KDF salt for email change & username login)
-- and zero-knowledge account recovery (recovery email + recovery key wrapped master key).

ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS kdf_salt TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS kdf_version INT NOT NULL DEFAULT 1;

ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_email TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_email_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_wrapped_master_key TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_wrapped_master_key_nonce TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_key_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_updated_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower
  ON users (lower(username))
  WHERE username IS NOT NULL;
