package core

import "context"

// GraphViews tells which views of the knowledge graph have something to
// show, so the web app hides tabs a project does not use (a family tree
// needs no network plan).
type GraphViews struct {
	Topology   bool `json:"topology"`
	IPAM       bool `json:"ipam"`
	Locations  bool `json:"locations"`
	Discovered bool `json:"discovered"`
}

// GraphViewsOf checks the project's network plan, addresses, locations and
// (for editors) devices found by agents.
func (s *Service) GraphViewsOf(ctx context.Context, a Actor, ref string) (GraphViews, error) {
	var v GraphViews
	topo, err := s.Topology(ctx, a, ref)
	if err != nil {
		return v, err
	}
	v.Topology = len(topo.Nodes) > 0
	if r, err := s.IPAM(ctx, a, ref); err == nil {
		v.IPAM = len(r.Subnets) > 0 || len(r.Outside) > 0 || len(r.Conflicts) > 0
	}
	if l, err := s.Locations(ctx, a, ref); err == nil {
		v.Locations = len(l) > 0
	}
	if d, err := s.Discovered(ctx, a, ref, true); err == nil {
		v.Discovered = len(d) > 0
	}
	return v, nil
}
