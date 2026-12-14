-- A refund arriving first creates a permanent tombstone with no claim.
CREATE TABLE IF NOT EXISTS deliveries (
  payment TEXT PRIMARY KEY NOT NULL,
  claim TEXT UNIQUE,
  token_hash TEXT UNIQUE,
  expires INTEGER NOT NULL DEFAULT 0,
  remaining INTEGER NOT NULL DEFAULT 0 CHECK (remaining BETWEEN 0 AND 3),
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0,1))
);
