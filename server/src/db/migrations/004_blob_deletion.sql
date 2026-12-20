-- Allow soft-deleted blobs to outlive their user row so object-storage GC can
-- remove orphaned R2/S3 objects after account deletion.

ALTER TABLE user_blobs ALTER COLUMN user_id DROP NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE table_name = 'user_blobs'
      AND constraint_name = 'user_blobs_user_id_fkey'
  ) THEN
    ALTER TABLE user_blobs DROP CONSTRAINT user_blobs_user_id_fkey;
  END IF;
END $$;

ALTER TABLE user_blobs
  ADD CONSTRAINT user_blobs_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
