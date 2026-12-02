-- +goose Up
-- "Confirm it's you" (ADR-0101): when this session last confirmed the
-- person (password, authenticator code, passkey or a fresh sign-in at the
-- SSO provider). Risky actions accept it for a few minutes.
ALTER TABLE sessions ADD COLUMN confirmed_at TIMESTAMPTZ;

-- +goose Down
ALTER TABLE sessions DROP COLUMN confirmed_at;
