package blocks

import "testing"

// Floor plan, tree and rack blocks moved into plugins (ADR-0087).
func TestGraphBlocksMoved(t *testing.T) {
	for _, k := range []string{"floorplan", "tree", "rack"} {
		if _, ok := Get(k); ok {
			t.Errorf("%s is still built in", k)
		}
	}
}
