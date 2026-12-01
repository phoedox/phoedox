package core

import (
	"math"
	"strconv"
	"strings"
)

// Rounded corners of rectangles and diamonds (WBElement.Corners). The web
// editor draws the same outlines (web/src/whiteboard.ts).

// RoundCorners reports whether the element is a shape drawn with rounded corners.
func (e WBElement) RoundCorners() bool { return e.Corners == "round" && WBRoundable(e.Type) }

// WBRoundable reports whether an element type takes rounded corners
// (Corners); lines and arrows round through their waypoints (Round).
func WBRoundable(typ string) bool { return typ == "rect" || typ == "diamond" }

// WBCornerRadius is the radius of rounded corners: a quarter of the shorter
// side, at most 32 (like Excalidraw).
func WBCornerRadius(w, h float64) float64 {
	return math.Min(32, math.Min(math.Abs(w), math.Abs(h))*0.25)
}

// WBRoundRectPath is the outline of a rectangle with rounded corners as an
// SVG path.
func WBRoundRectPath(x, y, w, h float64) string {
	r := WBCornerRadius(w, h)
	var b strings.Builder
	p := func(parts ...any) {
		for _, v := range parts {
			switch v := v.(type) {
			case string:
				b.WriteString(v)
			case float64:
				b.WriteString(pathNum(v))
			}
		}
	}
	arc := func(ex, ey float64) { p("A", r, " ", r, " 0 0 1 ", ex, " ", ey) }
	p("M", x+r, " ", y, "H", x+w-r)
	arc(x+w, y+r)
	p("V", y+h-r)
	arc(x+w-r, y+h)
	p("H", x+r)
	arc(x, y+h-r)
	p("V", y+r)
	arc(x+r, y)
	p("Z")
	return b.String()
}

// WBRoundDiamondPath is the outline of a diamond with rounded corners: each
// corner is cut on both edges and bridged by a curve through it.
func WBRoundDiamondPath(x, y, w, h float64) string {
	cx, cy := x+w/2, y+h/2
	pts := [4][2]float64{{cx, y}, {x + w, cy}, {cx, y + h}, {x, cy}}
	edge := math.Hypot(w/2, h/2)
	if edge == 0 {
		edge = 1
	}
	f := math.Min(0.25, WBCornerRadius(w, h)/edge)
	at := func(a, b [2]float64) [2]float64 { return [2]float64{a[0] + (b[0]-a[0])*f, a[1] + (b[1]-a[1])*f} }
	var b strings.Builder
	for i := 0; i <= 4; i++ {
		p, prev, next := pts[i%4], pts[(i+3)%4], pts[(i+1)%4]
		s, e := at(p, prev), at(p, next)
		if i == 0 {
			b.WriteString("M" + pathNum(e[0]) + " " + pathNum(e[1]))
			continue
		}
		b.WriteString("L" + pathNum(s[0]) + " " + pathNum(s[1]) + "Q" + pathNum(p[0]) + " " + pathNum(p[1]) + " " + pathNum(e[0]) + " " + pathNum(e[1]))
	}
	return b.String() + "Z"
}

func pathNum(v float64) string {
	return strconv.FormatFloat(math.Round(v*100)/100, 'f', -1, 64)
}
