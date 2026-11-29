package blocks

import (
	"regexp"
	"strings"
)

// Blocks that show the knowledge graph (ADR-0085): floor plan excerpts,
// read like web/src/blocks/floorplanblock.ts. They only name documents;
// whether those exist is checked by the core with the project at hand.
// Trees and racks moved into the plugins com.phoedox.tree and
// com.phoedox.rack (ADR-0087).

var (
	slugRe   = regexp.MustCompile(`^@?([a-z0-9]+(?:-[a-z0-9]+)*)$`)
	docSlug  = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*$`)
	dirRe    = regexp.MustCompile(`(?i)^(in|ein|eingehend|up|out|aus|ausgehend|down)$`)
	dirOutRe = regexp.MustCompile(`(?i)^(out|aus|ausgehend|down)$`)
)

// ParsePlan reads a floor plan block: the plan document and optionally a room.
func ParsePlan(src []byte) (plan, room string, ps []Problem) {
	for _, l := range lines(src) {
		k, v, ok := key(l, "plan", "grundriss", "room", "raum", "title", "titel", "devices", "geraete")
		if !ok {
			if docSlug.MatchString(l) && plan == "" {
				plan = l
				continue
			}
			ps = append(ps, problem("unknown line %q", l))
			continue
		}
		switch k {
		case "plan", "grundriss":
			if docSlug.MatchString(v) {
				plan = v
			} else {
				ps = append(ps, problem("%q is not a page slug (plan: <floor plan>)", v))
			}
		case "room", "raum":
			room = v
		}
	}
	if plan == "" && len(ps) == 0 {
		ps = append(ps, problem("which floor plan? plan: <page>"))
	}
	return plan, room, ps
}

func init() {
	Register(Def{Kind: "floorplan", Board: true, Data: true,
		Check: func(src []byte) []Problem { _, _, ps := ParsePlan(src); return ps },
		Text:  func(src []byte) string { p, r, _ := ParsePlan(src); return strings.TrimSpace(p + " " + r) }})
}
