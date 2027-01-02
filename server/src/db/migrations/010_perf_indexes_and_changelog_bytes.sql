-- Performance & quota accounting:
-- 1. Denormalize changelog_used_bytes onto user_sync_state to eliminate O(N) SUM(byte_length) scans inside FOR UPDATE.
-- 2. Add missing partial/functional indexes for recovery_email, pending/deleted blobs, session pruning, and archive jobs.
-- 3. Drop redundant idx_users_email (already enforced by UNIQUE constraint on users.email).

ALTER TABLE user_sync_state
  ADD COLUMN IF NOT EXISTS changelog_used_bytes BIGINT NOT NULL DEFAULT 0;

UPDATE user_sync_state s
SET changelog_used_bytes = COALESCE(u.used, 0)
FROM (
  SELECT user_id, SUM(byte_length)::bigint AS used
  FROM sync_changelog
  GROUP BY user_id
) u
WHERE s.user_id = u.user_id;

DROP INDEX IF EXISTS idx_users_email;

CREATE INDEX IF NOT EXISTS idx_users_recovery_email_lower
  ON users (lower(recovery_email))
  WHERE recovery_email IS NOT NULL AND recovery_email_verified = TRUE;

CREATE INDEX IF NOT EXISTS idx_user_blobs_pending_user
  ON user_blobs (user_id, byte_length)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_user_blobs_deleted_at
  ON user_blobs (deleted_at)
  WHERE status = 'deleted';

CREATE INDEX IF NOT EXISTS idx_sessions_grace_expires
  ON sessions (grace_expires_at)
  WHERE grace_expires_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sessions_revoked_at
  ON sessions (revoked_at)
  WHERE revoked_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sessions_user_active_created
  ON sessions (user_id, created_at DESC)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_archive_jobs_user_active
  ON archive_jobs (user_id)
  WHERE status IN ('queued', 'processing');

CREATE INDEX IF NOT EXISTS idx_archive_jobs_queued_created
  ON archive_jobs (created_at ASC)
  WHERE status = 'queued';
