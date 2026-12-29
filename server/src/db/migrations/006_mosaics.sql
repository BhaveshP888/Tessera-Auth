-- Mosaics v1: unlisted, frozen, end-to-end encrypted shareable pages.
-- Zero plaintext titles, notes, URLs, author names, or share keys are stored server-side.
-- blob_key is reserved for future Cloudflare R2 offloading (shares/<id>.enc).

CREATE TABLE IF NOT EXISTS mosaics (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ciphertext TEXT,
  nonce TEXT,
  owner_meta_ciphertext TEXT,
  owner_meta_nonce TEXT,
  byte_length INT NOT NULL,
  blob_key TEXT,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mosaics_user_created
  ON mosaics (user_id, created_at DESC);
