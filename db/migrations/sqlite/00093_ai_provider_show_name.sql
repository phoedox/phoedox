-- +goose Up
-- Whether the chat shows the provider's name next to its models.
ALTER TABLE ai_providers ADD COLUMN show_name BOOLEAN NOT NULL DEFAULT FALSE;

-- +goose Down
ALTER TABLE ai_providers DROP COLUMN show_name;
