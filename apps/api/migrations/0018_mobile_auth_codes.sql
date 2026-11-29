-- One-time codes that hand a completed OAuth sign-in to the mobile app. The app proves it started
-- the sign-in by sending the PKCE verifier whose SHA-256 matches `challenge`. Codes expire in five
-- minutes and are deleted on first use.
CREATE TABLE mobile_auth_codes (
  code_hash TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('github', 'atproto')),
  -- users.id for GitHub, or the AT Protocol DID.
  subject TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX mobile_auth_codes_expires ON mobile_auth_codes(expires_at);
