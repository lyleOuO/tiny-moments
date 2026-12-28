-- Tiny Moments V1.5 (PRD v1.5 ch.11): backend API tokens.
-- Only ADDs new tables; existing data is untouched. Token plaintext is
-- never stored: only its SHA-256 hash. Revocation is a timestamp so the
-- audit trail (name/scopes/created/last used) survives.
CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL DEFAULT 'read',
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER,
  window_start INTEGER NOT NULL DEFAULT 0,
  window_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens (token_hash);

-- Failed Bearer-auth attempts per IP hash, for the 10/min failure limit.
CREATE TABLE IF NOT EXISTS api_auth_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_hash TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_auth_attempts_ip
  ON api_auth_attempts (ip_hash, attempted_at DESC);
