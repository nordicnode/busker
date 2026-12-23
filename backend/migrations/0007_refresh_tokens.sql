-- Refresh-token revocation (backend delta auth). Only the SHA-256
-- hash of the refresh JWT jti is stored, never the token itself.
-- Rotation revokes the old row; replay then fails isActive.
-- Next migration checked against main 1fbe1e5 (0006 last; Space
-- delta's 0007_telemetry/0008_entitlement are .mjs-lane files not
-- landed, telemetry already landed as 0006 in PR #33).

CREATE TABLE refresh_tokens (
  jti_hash TEXT PRIMARY KEY CHECK (length(jti_hash) = 64),
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX idx_refresh_tokens_user ON refresh_tokens(user_id);
CREATE INDEX idx_refresh_tokens_expires ON refresh_tokens(expires_at);
