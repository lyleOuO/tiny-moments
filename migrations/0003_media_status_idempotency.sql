-- Tiny Moments V1.3 (PRD v1.3 sections 8.1/8.2/8.5/8.6/10.7/11):
-- media state machine, post soft-delete (hide first, clean up async),
-- upload/publish idempotency. Only ADDs columns and indexes; existing rows
-- and R2 objects are untouched. Legacy media rows backfill status='ready'
-- via the column default; legacy posts stay visible (deleted_at NULL).
-- pending_uploads remains the staging registry for unattached media and
-- gains the same status/idempotency columns (PRD 8.5: staging is carried
-- by the state machine; the table is kept so migration stays additive).

ALTER TABLE posts ADD COLUMN deleted_at INTEGER;
ALTER TABLE posts ADD COLUMN publish_idempotency_key TEXT;
ALTER TABLE posts ADD COLUMN publish_request_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_publish_idempotency
  ON posts (publish_idempotency_key) WHERE publish_idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_posts_visible_created
  ON posts (deleted_at, created_at DESC, id DESC);

ALTER TABLE media ADD COLUMN status TEXT NOT NULL DEFAULT 'ready';
ALTER TABLE media ADD COLUMN upload_idempotency_key TEXT;
ALTER TABLE media ADD COLUMN upload_fingerprint TEXT;
ALTER TABLE media ADD COLUMN updated_at INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS idx_media_upload_idempotency
  ON media (upload_idempotency_key) WHERE upload_idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_media_status ON media (status, updated_at);

ALTER TABLE pending_uploads ADD COLUMN status TEXT NOT NULL DEFAULT 'ready';
ALTER TABLE pending_uploads ADD COLUMN upload_idempotency_key TEXT;
ALTER TABLE pending_uploads ADD COLUMN upload_fingerprint TEXT;
ALTER TABLE pending_uploads ADD COLUMN updated_at INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS idx_pending_upload_idempotency
  ON pending_uploads (upload_idempotency_key) WHERE upload_idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pending_status ON pending_uploads (status, expires_at);

ALTER TABLE cleanup_tasks ADD COLUMN media_id TEXT;
ALTER TABLE cleanup_tasks ADD COLUMN last_error TEXT;

INSERT OR IGNORE INTO site_settings (key, value, updated_at) VALUES
  ('site_timezone', 'Asia/Shanghai', 0);
