-- Tiny Moments V1.5 (PRD v1.5 4.7): per-post visibility.
-- Only ADDs one column + index; existing posts stay public via the default,
-- existing rows and R2 objects are untouched.
ALTER TABLE posts ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public';
CREATE INDEX IF NOT EXISTS idx_posts_visibility_created
  ON posts (visibility, deleted_at, created_at DESC, id DESC);
