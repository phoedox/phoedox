-- +goose Up
-- The Health tab becomes optional like the others (ADR-0032). Existing projects
-- keep it; new projects start without it. "health" is last in core.Features.
UPDATE projects SET features = CASE WHEN features = '' THEN 'health' ELSE features || ',health' END;

-- +goose Down
UPDATE projects SET features = CASE WHEN features = 'health' THEN '' ELSE REPLACE(features, ',health', '') END;
