package core

import (
	"strings"
	"testing"
)

func TestRoundShapePaths(t *testing.T) {
	if r := WBCornerRadius(200, 100); r != 25 {
		t.Errorf("radius %v", r)
	}
	if r := WBCornerRadius(400, 300); r != 32 {
		t.Errorf("radius is capped: %v", r)
	}
	if got := WBRoundRectPath(0, 0, 200, 100); got != "M25 0H175A25 25 0 0 1 200 25V75A25 25 0 0 1 175 100H25A25 25 0 0 1 0 75V25A25 25 0 0 1 25 0Z" {
		t.Errorf("rect path %s", got)
	}
	d := WBRoundDiamondPath(0, 0, 200, 100)
	if !strings.HasPrefix(d, "M") || strings.Count(d, "Q") != 4 || !strings.HasSuffix(d, "Z") {
		t.Errorf("diamond path %s", d)
	}
	// The curves pass through the corners of the diamond.
	for _, corner := range []string{"Q100 0 ", "Q200 50 ", "Q100 100 ", "Q0 50 "} {
		if !strings.Contains(d, corner) {
			t.Errorf("missing corner %s in %s", corner, d)
		}
	}
	if !WBRoundable("rect") || !WBRoundable("diamond") || WBRoundable("ellipse") {
		t.Error("roundable types")
	}
}
