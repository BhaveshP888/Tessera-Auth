-- Phase 2: Full-Page Archive Job Queue (zero-knowledge sealed handoff via ephemeral X25519).
-- URL is cleared (set to '') immediately on completion or terminal failure.

CREATE TABLE IF NOT EXISTS archive_jobs (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bookmark_id TEXT NOT NULL,
  url TEXT NOT NULL,
  recipient_public_key_hex TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  attempts INT NOT NULL DEFAULT 0,
  blob_key TEXT,
  sha256 TEXT,
  nonce TEXT,
  worker_public_key_hex TEXT,
  byte_length INT,
  uncompressed_bytes INT,
  title TEXT,
  final_url TEXT,
  compression TEXT CHECK (compression IS NULL OR compression IN ('gzip', 'none')),
  truncated_assets INT NOT NULL DEFAULT 0,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_archive_jobs_status_created
  ON archive_jobs (status, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_archive_jobs_user_created
  ON archive_jobs (user_id, created_at DESC);
