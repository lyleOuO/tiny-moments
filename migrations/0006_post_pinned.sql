-- Tiny Moments pinned posts (2026-12-29): multiple posts may be pinned.
-- Only ADDs one nullable column + index; existing posts stay unpinned and
-- existing rows / R2 objects are untouched.
ALTER TABLE posts ADD COLUMN pinned_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_posts_pinned
  ON posts (deleted_at, visibility, pinned_at DESC, created_at DESC, id DESC);
