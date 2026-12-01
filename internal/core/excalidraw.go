package core

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"regexp"
	"sort"
	"strings"

	"github.com/phoedox/phoedox/internal/store"
)

// Excalidraw import (.excalidraw drawings and .excalidrawlib libraries) as
// whiteboards, for the import dialog and AI clients. Embedded images become
// project files; what a whiteboard cannot show comes back as notes.

// exEl is an element of an Excalidraw file (the fields the import reads).
type exEl struct {
	ID              string      `json:"id"`
	Type            string      `json:"type"`
	X               float64     `json:"x"`
	Y               float64     `json:"y"`
	Width           float64     `json:"width"`
	Height          float64     `json:"height"`
	StrokeColor     string      `json:"strokeColor"`
	BackgroundColor string      `json:"backgroundColor"`
	FillStyle       string      `json:"fillStyle"`
	StrokeWidth     float64     `json:"strokeWidth"`
	StrokeStyle     string      `json:"strokeStyle"`
	Roughness       *float64    `json:"roughness"`
	Opacity         *float64    `json:"opacity"`
	GroupIDs        []string    `json:"groupIds"`
	FrameID         string      `json:"frameId"`
	Locked          bool        `json:"locked"`
	IsDeleted       bool        `json:"isDeleted"`
	Text            string      `json:"text"`
	FontSize        float64     `json:"fontSize"`
	FontFamily      int         `json:"fontFamily"`
	TextAlign       string      `json:"textAlign"`
	ContainerID     string      `json:"containerId"`
	Name            string      `json:"name"`
	Points          [][]float64 `json:"points"`
	StartBinding    *struct {
		ElementID string `json:"elementId"`
	} `json:"startBinding"`
	EndBinding *struct {
		ElementID string `json:"elementId"`
	} `json:"endBinding"`
	Roundness *struct {
		Type int `json:"type"`
	} `json:"roundness"`
	FileID string `json:"fileId"`
	Link   string `json:"link"`
}

type exFile struct {
	MimeType string `json:"mimeType"`
	DataURL  string `json:"dataURL"`
}

type exDoc struct {
	Type         string            `json:"type"`
	Elements     []exEl            `json:"elements"`
	Files        map[string]exFile `json:"files"`
	LibraryItems []struct {
		Name     string `json:"name"`
		Elements []exEl `json:"elements"`
	} `json:"libraryItems"`
	Library [][]exEl `json:"library"` // version 1 libraries
}

// Excalidraw's palette (light theme) as the whiteboard's colour names.
var (
	exStroke = map[string]string{"#1e1e1e": "gray", "#000000": "gray", "#e03131": "red", "#f08c00": "orange", "#e8b800": "yellow", "#2f9e44": "green", "#1971c2": "blue", "#9c36b5": "purple", "#c2255c": "pink"}
	exFill   = map[string]string{"#e9ecef": "gray", "#ffc9c9": "red", "#ffd8a8": "orange", "#fff3bf": "yellow", "#ffec99": "yellow", "#b2f2bb": "green", "#a5d8ff": "blue", "#eebefa": "purple", "#fcc2d7": "pink"}
	exHex    = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	exDataRe = regexp.MustCompile(`^data:(image/(?:png|jpeg|gif|webp));base64,(.+)$`)
)

const (
	maxExElements = 5000
	maxExImages   = 100
	maxExImageMB  = 40 // all images of one file
)

// exColor keeps palette colours as names and others as #rrggbb.
func exColor(c string, palette map[string]string) string {
	c = strings.ToLower(strings.TrimSpace(c))
	if name, ok := palette[c]; ok {
		return name
	}
	if exHex.MatchString(c) {
		return c
	}
	return ""
}

// ExNote says what an import left out or drew differently: Key and Params
// for the web app's texts (import.ex.<key>), Text for AI clients.
type ExNote struct {
	Key    string         `json:"key"`
	Params map[string]any `json:"params,omitempty"`
	Text   string         `json:"text"`
}

func exNote(key string, n int, text string) ExNote {
	return ExNote{Key: key, Params: map[string]any{"count": n}, Text: fmt.Sprintf(text, n)}
}

// exImage is an embedded picture waiting to become a project file.
type exImage struct {
	ID   string // the Excalidraw file id
	Mime string
	Data []byte
}

// excalidrawResult is a converted file: whiteboard elements (images refer to
// "exfile:<id>" until their files are stored), the pictures and notes on
// what was left out or changed.
type excalidrawResult struct {
	Elements []WBElement
	Images   []exImage
	Notes    []ExNote
	Library  bool
}

// fromExcalidraw converts an .excalidraw or .excalidrawlib file.
func fromExcalidraw(data []byte) (excalidrawResult, error) {
	var res excalidrawResult
	var d exDoc
	if err := json.Unmarshal(data, &d); err != nil {
		return res, invalid("validation.import_excalidraw", nil, "upload an Excalidraw file (.excalidraw or .excalidrawlib)")
	}
	switch d.Type {
	case "excalidraw":
		res.Elements, res.Notes = convertExcalidraw(d.Elements)
	case "excalidrawlib":
		res.Library = true
		items := d.LibraryItems
		for _, l := range d.Library {
			items = append(items, struct {
				Name     string `json:"name"`
				Elements []exEl `json:"elements"`
			}{Elements: l})
		}
		res.Elements, res.Notes = layoutLibrary(items)
	default:
		return res, invalid("validation.import_excalidraw", nil, "upload an Excalidraw file (.excalidraw or .excalidrawlib)")
	}
	if len(res.Elements) > maxExElements {
		return res, invalid("validation.import_excalidraw_size", map[string]any{"max": maxExElements}, "at most %d elements", maxExElements)
	}
	// Pictures the drawing uses.
	used := map[string]bool{}
	for _, e := range res.Elements {
		if id, ok := strings.CutPrefix(e.File, "exfile:"); ok {
			used[id] = true
		}
	}
	ids := make([]string, 0, len(used))
	for id := range used {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	total, missing := 0, 0
	for _, id := range ids {
		f, ok := d.Files[id]
		m := exDataRe.FindStringSubmatch(strings.TrimSpace(f.DataURL))
		if !ok || m == nil || len(res.Images) >= maxExImages {
			missing++
			continue
		}
		raw, err := base64.StdEncoding.DecodeString(m[2])
		if err != nil || total+len(raw) > maxExImageMB<<20 {
			missing++
			continue
		}
		total += len(raw)
		res.Images = append(res.Images, exImage{ID: id, Mime: m[1], Data: raw})
	}
	if missing > 0 {
		res.Notes = append(res.Notes, exNote("images", missing, "%d pictures were missing in the file, were not PNG, JPEG, GIF or WebP, or were too large; they are left out"))
		have := map[string]bool{}
		for _, im := range res.Images {
			have["exfile:"+im.ID] = true
		}
		res.Elements = slicesDeleteFunc(res.Elements, func(e WBElement) bool { return e.Type == "image" && !have[e.File] })
	}
	return res, nil
}

func slicesDeleteFunc(es []WBElement, del func(WBElement) bool) []WBElement {
	out := es[:0]
	for _, e := range es {
		if !del(e) {
			out = append(out, e)
		}
	}
	return out
}

// convertExcalidraw turns Excalidraw elements into whiteboard elements.
func convertExcalidraw(src []exEl) ([]WBElement, []ExNote) {
	els := make([]exEl, 0, len(src))
	for _, x := range src {
		if !x.IsDeleted {
			els = append(els, x)
		}
	}
	byID := map[string]bool{}
	labels := map[string]exEl{}
	for _, x := range els {
		byID[x.ID] = true
	}
	for _, x := range els {
		if x.Type == "text" && x.ContainerID != "" && byID[x.ContainerID] {
			labels[x.ContainerID] = x
		}
	}
	ids := map[string]string{}
	id := func(old string) string {
		if v, ok := ids[old]; ok {
			return v
		}
		ids[old] = newID()
		return ids[old]
	}
	lost := map[string]int{}
	var out []WBElement
	for _, x := range els {
		e := WBElement{Stroke: exColor(x.StrokeColor, exStroke), Locked: x.Locked}
		if e.Stroke == "gray" {
			e.Stroke = "" // the default
		}
		if x.Roughness != nil && *x.Roughness == 0 {
			e.Smooth = true
		}
		if x.StrokeWidth > 0 && x.StrokeWidth != 2 {
			e.Width = math.Min(8, x.StrokeWidth)
		}
		if x.StrokeStyle == "dashed" || x.StrokeStyle == "dotted" {
			e.Dash = x.StrokeStyle
		}
		if x.Opacity != nil && *x.Opacity < 100 && *x.Opacity > 0 {
			e.Opacity = *x.Opacity / 100
		}
		for _, g := range x.GroupIDs {
			e.Groups = append(e.Groups, "g"+g)
		}
		if x.FrameID != "" && byID[x.FrameID] {
			e.Frame = id(x.FrameID)
		}
		if x.Link != "" {
			lost["link"]++
		}
		w, h := math.Abs(x.Width), math.Abs(x.Height)
		switch x.Type {
		case "rectangle", "ellipse", "diamond":
			e.ID, e.Type, e.X, e.Y, e.W, e.H = id(x.ID), x.Type, x.X, x.Y, w, h
			if x.Type == "rectangle" {
				e.Type = "rect"
			}
			if x.Roundness != nil && WBRoundable(e.Type) {
				e.Corners = "round"
			}
			if x.BackgroundColor != "" && x.BackgroundColor != "transparent" {
				e.Fill = exColor(x.BackgroundColor, exFill)
				if x.FillStyle == "hachure" || x.FillStyle == "cross-hatch" || x.FillStyle == "zigzag" {
					lost["hatch"]++
				}
			}
			if l, ok := labels[x.ID]; ok {
				e.Text = l.Text
				exFont(l, lost)
			}
			out = append(out, e)
		case "text":
			if x.ContainerID != "" && byID[x.ContainerID] {
				continue // the label of a shape or arrow
			}
			e.ID, e.Type, e.X, e.Y, e.W, e.H, e.Text = id(x.ID), "text", x.X, x.Y, w, h, x.Text
			if x.FontSize > 0 {
				e.FontSize = x.FontSize
			}
			if x.TextAlign == "center" || x.TextAlign == "right" {
				e.Align = x.TextAlign
			}
			exFont(x, lost)
			out = append(out, e)
		case "frame", "magicframe":
			out = append(out, WBElement{ID: id(x.ID), Type: "frame", X: x.X, Y: x.Y, W: w, H: h, Text: x.Name, Locked: x.Locked})
		case "arrow", "line", "freedraw":
			var pts [][2]float64
			for _, p := range x.Points {
				if len(p) >= 2 {
					pts = append(pts, [2]float64{x.X + p[0], x.Y + p[1]})
				}
			}
			if len(pts) < 2 {
				continue
			}
			e.ID, e.Points = id(x.ID), pts
			e.Type = x.Type
			if x.Type == "freedraw" {
				e.Type = "pen"
			} else {
				if x.StartBinding != nil && byID[x.StartBinding.ElementID] {
					e.Start = &WBBinding{Element: id(x.StartBinding.ElementID)}
				}
				if x.EndBinding != nil && byID[x.EndBinding.ElementID] {
					e.End = &WBBinding{Element: id(x.EndBinding.ElementID)}
				}
				e.Round = x.Roundness != nil
				if l, ok := labels[x.ID]; ok {
					e.Text = l.Text
				}
			}
			out = append(out, e)
		case "image":
			if x.FileID == "" {
				continue
			}
			e.ID, e.Type, e.X, e.Y, e.W, e.H, e.File = id(x.ID), "image", x.X, x.Y, w, h, "exfile:"+x.FileID
			out = append(out, e)
		default:
			lost["other"]++
		}
	}
	// Bindings to elements that were not imported are dropped.
	have := map[string]bool{}
	for _, e := range out {
		have[e.ID] = true
	}
	for i := range out {
		if out[i].Start != nil && !have[out[i].Start.Element] {
			out[i].Start = nil
		}
		if out[i].End != nil && !have[out[i].End.Element] {
			out[i].End = nil
		}
		if out[i].Frame != "" && !have[out[i].Frame] {
			out[i].Frame = ""
		}
	}
	return out, lostNotes(lost)
}

// exLost: the keys of what gets lost and their texts for AI clients.
var exLost = map[string]string{
	"hatch": "%d hatched fills are drawn solid",
	"font":  "%d texts in other fonts (Cascadia, Lilita, Comic Shanns …) use the whiteboard's font",
	"link":  "%d links on elements are left out",
	"other": "%d elements of kinds a whiteboard does not have (embeds, iframes …) are left out",
}

func lostNotes(lost map[string]int) []ExNote {
	keys := make([]string, 0, len(lost))
	for k := range lost {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := []ExNote{}
	for _, k := range keys {
		out = append(out, exNote(k, lost[k], exLost[k]))
	}
	return out
}

// exFont notes fonts the whiteboard does not have (it draws its own hand
// and sans fonts).
func exFont(x exEl, lost map[string]int) {
	switch x.FontFamily {
	case 0, 1, 2, 5, 6: // Virgil, Helvetica, Excalifont, Nunito
	default:
		lost["font"]++
	}
}

// layoutLibrary places the items of a library side by side, each in a frame
// with its name, to copy from (templates).
func layoutLibrary(items []struct {
	Name     string `json:"name"`
	Elements []exEl `json:"elements"`
}) ([]WBElement, []ExNote) {
	const cols, gap, pad = 4, 80.0, 40.0
	var out []WBElement
	lost := map[string]int{}
	x, y, rowH := 0.0, 0.0, 0.0
	for i, it := range items {
		els, notes := convertExcalidraw(it.Elements)
		for _, n := range notes {
			lost[n.Key] += n.Params["count"].(int)
		}
		if len(els) == 0 {
			continue
		}
		minX, minY, maxX, maxY := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
		for _, e := range els {
			bx, by, bw, bh := wbBox(e)
			minX, minY, maxX, maxY = math.Min(minX, bx), math.Min(minY, by), math.Max(maxX, bx+bw), math.Max(maxY, by+bh)
		}
		w, h := maxX-minX+2*pad, maxY-minY+2*pad+30
		if i > 0 && i%cols == 0 {
			x, y, rowH = 0, y+rowH+gap, 0
		}
		name := strings.TrimSpace(it.Name)
		if name == "" {
			name = fmt.Sprintf("Item %d", i+1)
		}
		frame := WBElement{ID: newID(), Type: "frame", X: x, Y: y, W: w, H: h, Text: name}
		out = append(out, frame)
		dx, dy := x+pad-minX, y+pad+30-minY
		for _, e := range els {
			e.X, e.Y = e.X+dx, e.Y+dy
			for k := range e.Points {
				e.Points[k][0] += dx
				e.Points[k][1] += dy
			}
			if e.Frame == "" && e.Type != "frame" {
				e.Frame = frame.ID
			}
			out = append(out, e)
		}
		x += w + gap
		rowH = math.Max(rowH, h)
	}
	return out, lostNotes(lost)
}

// wbBox is the extent of an element (points for lines and strokes).
func wbBox(e WBElement) (x, y, w, h float64) {
	if len(e.Points) == 0 {
		return e.X, e.Y, e.W, e.H
	}
	minX, minY, maxX, maxY := e.Points[0][0], e.Points[0][1], e.Points[0][0], e.Points[0][1]
	for _, p := range e.Points {
		minX, minY, maxX, maxY = math.Min(minX, p[0]), math.Min(minY, p[1]), math.Max(maxX, p[0]), math.Max(maxY, p[1])
	}
	return minX, minY, maxX - minX, maxY - minY
}

// ExcalidrawImport is the result of importing an Excalidraw file.
type ExcalidrawImport struct {
	Document *store.Document `json:"document,omitempty"`
	Elements int             `json:"elements"`
	Images   int             `json:"images"`
	Library  bool            `json:"library,omitempty"`
	// Notes say what the whiteboard left out or drew differently.
	Notes []ExNote `json:"notes"`
}

// ImportExcalidraw makes a whiteboard from an .excalidraw or .excalidrawlib
// file: a new one (title, category), or it replaces the board doc.
// Embedded pictures become files of the whiteboard (editors).
func (s *Service) ImportExcalidraw(ctx context.Context, a Actor, ref, doc, title, category string, data []byte) (ExcalidrawImport, error) {
	out := ExcalidrawImport{Notes: []ExNote{}}
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return out, err
	}
	conv, err := fromExcalidraw(data)
	if err != nil {
		return out, err
	}
	out.Library, out.Notes = conv.Library, append(out.Notes, conv.Notes...)
	board := Whiteboard{}
	for _, e := range conv.Elements {
		if !strings.HasPrefix(e.File, "exfile:") {
			board.Elements = append(board.Elements, e)
		}
	}
	// The whiteboard first (without pictures), so the pictures can belong to it.
	var target store.Document
	if doc == "" {
		title = strings.TrimSpace(title)
		if title == "" {
			title = "Excalidraw"
			if conv.Library {
				title = "Excalidraw library"
			}
		}
		res, err := s.CreateDocument(ctx, a, ref, DocumentInput{Type: store.DocWhiteboard, Title: title, Category: category, Whiteboard: &board})
		if err != nil {
			return out, err
		}
		if res.Document == nil {
			return out, invalid("validation.import_excalidraw_suggest", nil, "the whiteboard became a suggestion; import pictures after it is accepted")
		}
		target = *res.Document
	} else {
		if _, target, err = s.docAccess(ctx, a, ref, doc, store.RoleEditor); err != nil {
			return out, err
		}
		if target.Type != store.DocWhiteboard {
			return out, invalid("validation.import_excalidraw_target", nil, "%q is not a whiteboard", doc)
		}
	}
	files, failed := map[string]string{}, 0
	for _, im := range conv.Images {
		sp, err := s.spool(bytes.NewReader(im.Data))
		if err != nil {
			failed++
			continue
		}
		ext := map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}[im.Mime]
		f, err := s.ingest(ctx, a, p, sp, "excalidraw-"+im.ID+ext, target.ID, "", nil)
		_ = os.Remove(sp.path)
		if err != nil {
			failed++
			continue
		}
		files["exfile:"+im.ID] = f.ID
	}
	if failed > 0 {
		out.Notes = append(out.Notes, exNote("stored", failed, "%d pictures could not be stored (quota or size); they are left out"))
	}
	board.Elements = board.Elements[:0]
	for _, e := range conv.Elements {
		if strings.HasPrefix(e.File, "exfile:") {
			id, ok := files[e.File]
			if !ok {
				continue
			}
			e.File = id
			out.Images++
		}
		board.Elements = append(board.Elements, e)
	}
	if doc != "" || out.Images > 0 {
		res, err := s.UpdateDocument(ctx, a, ref, target.ID, DocumentPatch{Whiteboard: &board})
		if err != nil {
			return out, err
		}
		if res.Document != nil {
			target = *res.Document
		}
	}
	out.Document, out.Elements = &target, len(board.Elements)
	return out, nil
}
