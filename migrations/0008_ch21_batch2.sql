-- Chapter 21 batch 2 (2026-12-29): mood/weather marker, city-level
-- location, and LQIP placeholder data. Additive only: existing posts
-- and media keep NULLs and render exactly as before (no marker, no
-- city, neutral placeholder block).
ALTER TABLE posts ADD COLUMN mood TEXT;
ALTER TABLE posts ADD COLUMN city TEXT;
ALTER TABLE media ADD COLUMN placeholder TEXT;
ALTER TABLE pending_uploads ADD COLUMN placeholder TEXT;
