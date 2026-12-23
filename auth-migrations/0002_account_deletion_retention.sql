-- One-way email fingerprints used to prevent account deletion/recreation from
-- issuing another Free monthly grant before the current usage period ends.
-- Raw email addresses are never stored in this table.
CREATE TABLE IF NOT EXISTS account_deletion_retention (
  email_hash TEXT PRIMARY KEY CHECK (length(email_hash) = 64),
  user_id TEXT,
  expires_at TEXT NOT NULL
    CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
  status TEXT NOT NULL CHECK (status IN ('pending', 'active')),
  created_at TEXT NOT NULL
    CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at)
);

CREATE INDEX IF NOT EXISTS idx_account_deletion_retention_expiry
  ON account_deletion_retention(expires_at, status);
