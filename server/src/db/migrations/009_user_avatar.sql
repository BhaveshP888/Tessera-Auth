-- Add optional user avatar data URI column (128x128 raster WebP/JPEG/PNG, EXIF stripped client-side).
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;
