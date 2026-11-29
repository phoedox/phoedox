-- +goose Up
-- Binding AI instructions (ADR-0094): a page marked binding is given to AI
-- clients and the AI chat of its project ('project') or of every project of
-- its organization ('organization'), and written into repositories as
-- AGENTS.md on hand-off.
ALTER TABLE page_rules ADD COLUMN binding TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE page_rules DROP COLUMN binding;
