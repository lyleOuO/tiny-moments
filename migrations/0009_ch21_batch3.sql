-- Chapter 21 batch 3 (2026-12-29): edit history (21.16).
-- Additive only: a new revisions table plus a nullable detached_at
-- marker on media. Media removed from a post but still referenced by
-- a retained revision is detached (hidden everywhere, admin-only
-- direct access) instead of entering cleanup, so restoring an old
-- version brings its images back. Existing rows keep NULL = attached.
CREATE TABLE IF NOT EXISTS post_revisions (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_post_revisions_post
  ON post_revisions (post_id, created_at DESC, id DESC);
ALTER TABLE media ADD COLUMN detached_at INTEGER;
