-- Phase 3: R2/S3 encrypted blob tracking for quota accounting and orphan garbage collection

CREATE TABLE IF NOT EXISTS user_blobs (
  blob_key TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL,
  byte_length BIGINT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'committed', 'deleted')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_user_blobs_gc
  ON user_blobs (status, created_at)
  WHERE status IN ('pending', 'deleted');

CREATE INDEX IF NOT EXISTS idx_user_blobs_user
  ON user_blobs (user_id)
  WHERE status = 'committed';
