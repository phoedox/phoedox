-- +goose Up
-- Cache writes that last one hour are priced on their own (ADR-0099).
ALTER TABLE ai_usage ADD COLUMN cache_write_1h INTEGER NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE ai_usage DROP COLUMN cache_write_1h;
