package blocks

import "regexp"

// Blocks that showed the knowledge graph (floor plan excerpts, trees and
// racks) moved into the plugins com.phoedox.floorplan, com.phoedox.tree
// and com.phoedox.rack (ADR-0087).

// docSlug is the slug of a document a block names.
var docSlug = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*$`)
