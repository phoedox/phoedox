-- +goose Up
-- Who may start a hand-off besides people (ADR-0094, Jan 2026-11-30):
-- off (AI clients only preview), suggest, direct, or auto (like the
-- project's AI write mode). The run budget of a project now inherits the
-- organization's or instance's default when 0.
ALTER TABLE handoff_settings ADD COLUMN ai_start TEXT NOT NULL DEFAULT 'off';
UPDATE handoff_settings SET run_budget_cents = 0;

-- +goose Down
ALTER TABLE handoff_settings DROP COLUMN ai_start;
