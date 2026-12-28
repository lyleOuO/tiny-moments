-- Tiny Moments delete undo (PRD v1.5 21.4): web deletes soft-hide the
-- post and keep media untouched for an ~8s undo window. Only ADDs two
-- nullable columns + index; existing rows/content are untouched.
ALTER TABLE posts ADD COLUMN delete_undo_until INTEGER;
ALTER TABLE posts ADD COLUMN delete_prev_updated_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_posts_delete_undo
  ON posts (deleted_at, delete_undo_until);
