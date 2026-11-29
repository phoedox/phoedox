package blocks

import "testing"

func TestGraphBlocks(t *testing.T) {
	if p, r, ps := ParsePlan([]byte("plan: erdgeschoss\nroom: Küche")); p != "erdgeschoss" || r != "Küche" || len(ps) > 0 {
		t.Fatalf("plan: %q %q %v", p, r, ps)
	}
	for name, c := range map[string][2]string{
		"plan no plan":  {"floorplan", "room: Küche"},
		"plan bad slug": {"floorplan", "plan: Erd Geschoss"},
	} {
		if len(Check(c[0], []byte(c[1]))) == 0 {
			t.Errorf("%s: no problem", name)
		}
	}
	if d, _ := Get("floorplan"); !d.Data || !d.Board {
		t.Error("floorplan: data and board expected")
	}
	// tree and rack moved into plugins (ADR-0087).
	for _, k := range []string{"tree", "rack"} {
		if _, ok := Get(k); ok {
			t.Errorf("%s is still built in", k)
		}
	}
}
