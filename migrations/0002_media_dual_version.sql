-- Tiny Moments V1.2 (PRD v1.2 sections 8.2/8.6/10): dual-version media.
-- Only ADDs nullable columns; existing rows and R2 objects are untouched.
-- Legacy single-version images keep using r2_key/mime_type/file_size and are
-- resolved as a fallback by the application (thumb/display keys are NULL).
-- New images write thumb_key/display_key + format/dimensions/sizes, and also
-- mirror the display version into r2_key/mime_type/file_size so the original
-- NOT NULL columns stay satisfied.
-- pending_uploads gets the same dual-version columns: a staged upload is
-- written directly to its final moments/YYYY/MM/{image_id}/thumb|display
-- path and only gains a post association on publish (no object move).

ALTER TABLE media ADD COLUMN thumb_key TEXT;
ALTER TABLE media ADD COLUMN display_key TEXT;
ALTER TABLE media ADD COLUMN format TEXT;
ALTER TABLE media ADD COLUMN width INTEGER;
ALTER TABLE media ADD COLUMN height INTEGER;
ALTER TABLE media ADD COLUMN thumb_width INTEGER;
ALTER TABLE media ADD COLUMN thumb_height INTEGER;
ALTER TABLE media ADD COLUMN display_size INTEGER;
ALTER TABLE media ADD COLUMN thumb_size INTEGER;

ALTER TABLE pending_uploads ADD COLUMN thumb_key TEXT;
ALTER TABLE pending_uploads ADD COLUMN display_key TEXT;
ALTER TABLE pending_uploads ADD COLUMN format TEXT;
ALTER TABLE pending_uploads ADD COLUMN width INTEGER;
ALTER TABLE pending_uploads ADD COLUMN height INTEGER;
ALTER TABLE pending_uploads ADD COLUMN thumb_width INTEGER;
ALTER TABLE pending_uploads ADD COLUMN thumb_height INTEGER;
ALTER TABLE pending_uploads ADD COLUMN display_size INTEGER;
ALTER TABLE pending_uploads ADD COLUMN thumb_size INTEGER;
