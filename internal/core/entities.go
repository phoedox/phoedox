package core

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/phoedox/phoedox/internal/graph"
	"github.com/phoedox/phoedox/internal/store"
)

// EntityInput creates or updates an entity (matched by slug).
type EntityInput struct {
	Kind  string         `json:"kind"`
	Name  string         `json:"name"`
	Slug  string         `json:"slug,omitempty"`
	Attrs map[string]any `json:"attrs,omitempty"`
}

// EdgeInput links two entities by id or slug.
type EdgeInput struct {
	From  string         `json:"from"`
	Rel   string         `json:"rel"`
	To    string         `json:"to"`
	Attrs map[string]any `json:"attrs,omitempty"`
}

// EntityResult is either an applied change or a pending suggestion.
type EntityResult struct {
	Applied    bool              `json:"applied"`
	Created    bool              `json:"created,omitempty"`
	Entity     *store.Entity     `json:"entity,omitempty"`
	Edge       *store.Edge       `json:"edge,omitempty"`
	Suggestion *store.Suggestion `json:"suggestion,omitempty"`
}

// EntityDetail is an entity with its edges and the documents mentioning it.
type EntityDetail struct {
	Entity    store.Entity     `json:"entity"`
	Edges     []store.Edge     `json:"edges"`
	Documents []store.Document `json:"documents"`
}

func validRel(rel string) bool {
	if rel == "" || len(rel) > 40 {
		return false
	}
	for _, r := range rel {
		if !(r >= 'a' && r <= 'z' || r == '_' || r >= '0' && r <= '9') {
			return false
		}
	}
	return true
}

func (in *EntityInput) normalize() error {
	in.Name = strings.TrimSpace(in.Name)
	in.Kind = strings.TrimSpace(in.Kind)
	if in.Name == "" || in.Kind == "" {
		return invalid("validation.kind_name_required", nil, "kind and name are required")
	}
	if !validRel(in.Kind) {
		return invalid("validation.kind", nil, "kind must be lowercase letters, digits and _")
	}
	if in.Slug == "" {
		in.Slug = graph.Slugify(in.Name)
	}
	if err := graph.ValidateSlug(in.Slug); err != nil {
		return invalid("validation.slug", nil, "slug: %v", err)
	}
	return nil
}

// Entities lists entities of a project.
func (s *Service) Entities(ctx context.Context, a Actor, ref, kind string) ([]store.Entity, error) {
	p, err := s.project(ctx, a, ref, store.RoleVisitor)
	if err != nil {
		return nil, err
	}
	return s.DB.ListEntities(ctx, p.ID, kind)
}

// Entity returns an entity with edges and mentioning documents.
func (s *Service) Entity(ctx context.Context, a Actor, ref, entRef string) (EntityDetail, error) {
	p, err := s.project(ctx, a, ref, store.RoleVisitor)
	if err != nil {
		return EntityDetail{}, err
	}
	e, err := s.DB.GetEntity(ctx, p.ID, entRef)
	if err != nil {
		return EntityDetail{}, err
	}
	edges, err := s.DB.EdgesOf(ctx, e.ID)
	if err != nil {
		return EntityDetail{}, err
	}
	docs, err := s.DB.DocumentsMentioning(ctx, e.ID)
	if edges == nil {
		edges = []store.Edge{}
	}
	if docs == nil {
		docs = []store.Document{}
	}
	return EntityDetail{Entity: e, Edges: edges, Documents: docs}, err
}

// UpsertEntity creates or updates an entity.
func (s *Service) UpsertEntity(ctx context.Context, a Actor, ref string, in EntityInput) (EntityResult, error) {
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return EntityResult{}, err
	}
	if err := in.normalize(); err != nil {
		return EntityResult{}, err
	}
	m, err := s.model(ctx, p.ID)
	if err != nil {
		return EntityResult{}, err
	}
	k, ok := m.Find(in.Kind)
	if !ok {
		return EntityResult{}, invalid("validation.kind_unknown", map[string]any{"kind": in.Kind}, "unknown kind %q; see get_data_model or define the kind first", in.Kind)
	}
	if in.Attrs, err = checkAttrs(k, in.Attrs); err != nil {
		return EntityResult{}, err
	}
	if sug, ok, err := s.maybeSuggest(ctx, a, p, "entity.upsert", "Eintrag „"+in.Name+"“ ("+in.Kind+")", opPayload{Project: p.ID, Entity: &in}); ok || err != nil {
		return EntityResult{Suggestion: sug}, err
	}
	return s.upsertEntity(ctx, a, p, in)
}

func (s *Service) upsertEntity(ctx context.Context, a Actor, p store.Project, in EntityInput) (EntityResult, error) {
	attrs, _ := json.Marshal(in.Attrs)
	if in.Attrs == nil {
		attrs = []byte("{}")
	}
	source := string(graph.SourceManual)
	if a.Via == "mcp" {
		source = "mcp"
	}
	if a.Plugin != "" {
		source = string(graph.SourcePlugin)
	}
	e, created, err := s.DB.UpsertEntity(ctx, store.Entity{ID: newID(), ProjectID: p.ID, Kind: in.Kind, Slug: in.Slug, Name: in.Name, Attrs: attrs, Source: source})
	if err != nil {
		return EntityResult{}, err
	}
	s.event(ctx, a, "entity.upsert", e.ID, in)
	s.indexEntity(ctx, e)
	if created {
		s.ruleEntityCreated(ctx, a, p, e)
	}
	return EntityResult{Applied: true, Created: created, Entity: &e}, nil
}

// DeleteEntity moves an entity and its edges to the trash.
func (s *Service) DeleteEntity(ctx context.Context, a Actor, ref, entRef string) (EntityResult, error) {
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return EntityResult{}, err
	}
	e, err := s.DB.GetEntity(ctx, p.ID, entRef)
	if err != nil {
		return EntityResult{}, err
	}
	if sug, ok, err := s.maybeSuggest(ctx, a, p, "entity.delete", "Eintrag „"+e.Name+"“ löschen", opPayload{Project: p.ID, EntityRef: e.ID}); ok || err != nil {
		return EntityResult{Suggestion: sug}, err
	}
	if err := s.DB.DeleteEntity(ctx, e.ID); err != nil {
		return EntityResult{}, err
	}
	s.event(ctx, a, "entity.delete", e.ID, nil)
	s.unindex(ctx, e.ID)
	return EntityResult{Applied: true, Entity: &e}, nil
}

// Link creates an edge between two entities of the project.
func (s *Service) Link(ctx context.Context, a Actor, ref string, in EdgeInput) (EntityResult, error) {
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return EntityResult{}, err
	}
	if !validRel(in.Rel) {
		return EntityResult{}, invalid("validation.rel", nil, "rel must be lowercase letters, digits and _, e.g. located_in")
	}
	from, err := s.DB.GetEntity(ctx, p.ID, in.From)
	if err != nil {
		return EntityResult{}, invalid("validation.entity_not_found", map[string]any{"entity": in.From}, "from: entity %q not found", in.From)
	}
	to, err := s.DB.GetEntity(ctx, p.ID, in.To)
	if err != nil {
		return EntityResult{}, invalid("validation.entity_not_found", map[string]any{"entity": in.To}, "to: entity %q not found", in.To)
	}
	in.From, in.To = from.ID, to.ID
	m, err := s.model(ctx, p.ID)
	if err != nil {
		return EntityResult{}, err
	}
	if in.Rel == "mounted_in" {
		if err := rackPlace(in.Attrs); err != nil {
			return EntityResult{}, err
		}
	}
	if allowed := m.AllowedRels(from.Kind, to.Kind); !slices.Contains(allowed, in.Rel) {
		return EntityResult{}, invalid("validation.rel_not_allowed", map[string]any{"rel": in.Rel, "from": from.Kind, "to": to.Kind, "allowed": strings.Join(allowed, ", ")},
			"relation %q is not allowed from %s to %s; allowed: %s", in.Rel, from.Kind, to.Kind, strings.Join(allowed, ", "))
	}
	if sug, ok, err := s.maybeSuggest(ctx, a, p, "edge.link", from.Name+" –"+in.Rel+"→ "+to.Name, opPayload{Project: p.ID, Edge: &in}); ok || err != nil {
		return EntityResult{Suggestion: sug}, err
	}
	return s.link(ctx, a, in)
}

func (s *Service) link(ctx context.Context, a Actor, in EdgeInput) (EntityResult, error) {
	attrs, _ := json.Marshal(in.Attrs)
	if in.Attrs == nil {
		attrs = []byte("{}")
	}
	// Edges a plugin draws carry it as their source ("plugin:<id>"), so it
	// can tell its own edges from those people drew.
	source := string(graph.SourceManual)
	if a.Plugin != "" {
		source = string(graph.SourcePlugin) + ":" + a.Plugin
	}
	e, err := s.DB.LinkEntities(ctx, store.Edge{ID: newID(), From: in.From, Rel: in.Rel, To: in.To, Attrs: attrs, Source: source})
	if err != nil {
		return EntityResult{}, err
	}
	s.event(ctx, a, "edge.link", e.ID, in)
	return EntityResult{Applied: true, Edge: &e}, nil
}

// Unlink removes edges between two entities (rel empty = all).
func (s *Service) Unlink(ctx context.Context, a Actor, ref string, in EdgeInput) (EntityResult, error) {
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return EntityResult{}, err
	}
	from, err := s.DB.GetEntity(ctx, p.ID, in.From)
	if err != nil {
		return EntityResult{}, err
	}
	to, err := s.DB.GetEntity(ctx, p.ID, in.To)
	if err != nil {
		return EntityResult{}, err
	}
	in.From, in.To = from.ID, to.ID
	if sug, ok, err := s.maybeSuggest(ctx, a, p, "edge.unlink", from.Name+" –"+in.Rel+"→ "+to.Name+" entfernen", opPayload{Project: p.ID, Edge: &in}); ok || err != nil {
		return EntityResult{Suggestion: sug}, err
	}
	if err := s.DB.UnlinkEntities(ctx, in.From, in.Rel, in.To); err != nil {
		return EntityResult{}, err
	}
	s.event(ctx, a, "edge.unlink", from.ID, in)
	return EntityResult{Applied: true}, nil
}

// Traverse follows edges from an entity up to depth (capped by MaxDepth).
func (s *Service) Traverse(ctx context.Context, a Actor, ref, entRef, rel, dir string, depth int) ([]store.Hop, error) {
	p, err := s.project(ctx, a, ref, store.RoleVisitor)
	if err != nil {
		return nil, err
	}
	e, err := s.DB.GetEntity(ctx, p.ID, entRef)
	if err != nil {
		return nil, err
	}
	if depth <= 0 || depth > s.MaxDepth {
		depth = s.MaxDepth
	}
	if dir != "in" && dir != "both" {
		dir = "out"
	}
	return s.DB.Traverse(ctx, e.ID, rel, dir, depth)
}

// Search searches one project or all visible projects. Hits the actor may
// not see (restricted pages, files of such pages, everything but shared
// pages for people with single-page access) are dropped.
func (s *Service) Search(ctx context.Context, a Actor, query, ref string, limit int) ([]store.Hit, error) {
	var ps []store.Project
	if ref != "" {
		p, err := s.project(ctx, a, ref, store.RoleDoc)
		if err != nil {
			return nil, err
		}
		ps = []store.Project{p}
	} else {
		var err error
		if ps, err = s.Projects(ctx, a); err != nil {
			return nil, err
		}
	}
	byID := map[string]store.Project{}
	ids := make([]string, 0, len(ps))
	for _, p := range ps {
		byID[p.ID] = p
		ids = append(ids, p.ID)
	}
	hits, err := s.DB.Search(ctx, ids, query, limit)
	if err != nil {
		return nil, err
	}
	// Semantic search (when switched on) adds hits close in meaning.
	if sem := s.semanticHits(ctx, ids, query, 20); len(sem) > 0 {
		if limit <= 0 || limit > 100 {
			limit = 30
		}
		hits = fuseHits(hits, sem, limit)
	}
	docRules := map[string]func(string, bool) bool{}
	fileRules := map[string]func(store.File) bool{}
	restricted, err := s.DB.RestrictedDocs(ctx, ids)
	if err != nil {
		return nil, err
	}
	out := hits[:0]
	for _, h := range hits {
		p := byID[h.ProjectID]
		if h.Type == "task" {
			// Kind holds the board: the card is visible with its board.
			board, err := s.DB.GetDocument(ctx, p.ID, h.Kind)
			if err != nil {
				continue
			}
			h.Kind = "task"
			if p.Role != store.RoleOwner {
				see, ok := docRules[p.ID]
				if !ok {
					if see, err = s.docFilter(ctx, a, p); err != nil {
						return nil, err
					}
					docRules[p.ID] = see
				}
				if !see(board.ID, board.Restricted) {
					continue
				}
			}
			out = append(out, h)
			continue
		}
		if p.Role == store.RoleOwner {
			out = append(out, h)
			continue
		}
		switch h.Type {
		case "document":
			see, ok := docRules[p.ID]
			if !ok {
				if see, err = s.docFilter(ctx, a, p); err != nil {
					return nil, err
				}
				docRules[p.ID] = see
			}
			if see(h.ID, restricted[h.ID]) {
				out = append(out, h)
			}
		case "file":
			allowed, ok := fileRules[p.ID]
			if !ok {
				if allowed, err = s.fileRule(ctx, a, p); err != nil {
					return nil, err
				}
				fileRules[p.ID] = allowed
			}
			if f, err := s.DB.GetFile(ctx, h.ID); err == nil && allowed(f) {
				out = append(out, h)
			}
		default:
			if rank[p.Role] >= rank[store.RoleVisitor] {
				out = append(out, h)
			}
		}
	}
	return out, nil
}

// Graph is the whole knowledge graph of a project.
type Graph struct {
	Entities []store.Entity `json:"entities"`
	Edges    []store.Edge   `json:"edges"`
}

// ProjectGraph returns all entities and edges of a project.
func (s *Service) ProjectGraph(ctx context.Context, a Actor, ref string) (Graph, error) {
	p, err := s.project(ctx, a, ref, store.RoleVisitor)
	if err != nil {
		return Graph{}, err
	}
	es, err := s.DB.ListEntities(ctx, p.ID, "")
	if err != nil {
		return Graph{}, err
	}
	edges, err := s.DB.EdgesOfProject(ctx, p.ID)
	if es == nil {
		es = []store.Entity{}
	}
	if edges == nil {
		edges = []store.Edge{}
	}
	return Graph{Entities: es, Edges: edges}, err
}

// rackPlace checks the position of a device in a rack: u is the lowest
// height unit it occupies (1 = bottom), height the units it takes.
func rackPlace(attrs map[string]any) error {
	for _, k := range []string{"u", "height"} {
		v, ok := attrs[k]
		if !ok {
			continue
		}
		f, isNum := v.(float64)
		if i, isInt := v.(int); isInt {
			f, isNum = float64(i), true
		}
		if !isNum || f != float64(int(f)) || f < 1 || f > 60 {
			return invalid("validation.rack_unit", map[string]any{"field": k}, "%s must be a whole number of height units from 1 to 60", k)
		}
		attrs[k] = int(f)
	}
	return nil
}
