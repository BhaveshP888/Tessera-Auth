-- Additive visibility column for Mosaics:
-- 'private' (default): only the logged-in owner account can read ciphertext.
-- 'public': anyone with the full /s/<id>#<key> unlisted link can read ciphertext.

ALTER TABLE mosaics
  ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'private';
