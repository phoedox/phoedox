-- +goose Up
-- Four-eyes approval (ADR-0093): publishing a draft and accepting AI
-- suggestions need a second person. writers are the actors who changed a
-- draft's content (participants also count people who only opened it).
ALTER TABLE projects ADD COLUMN four_eyes BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE drafts ADD COLUMN writers TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE drafts DROP COLUMN writers;
ALTER TABLE projects DROP COLUMN four_eyes;
