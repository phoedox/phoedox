package core

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/phoedox/phoedox/internal/blob"
	"github.com/phoedox/phoedox/internal/store"
)

const exPNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

// Excalidraw drawings and libraries become whiteboards; pictures become
// files of the board, and notes say what got lost.
func TestImportExcalidraw(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _ := setup(t)
	dir := t.TempDir()
	s.Blobs = blob.Local{Dir: filepath.Join(dir, "files")}
	s.TempDir = filepath.Join(dir, "tmp")
	s.MaxUpload = 1 << 20
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Haus"})
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)
	drawing := `{"type":"excalidraw","version":2,"elements":[
		{"id":"f","type":"frame","x":0,"y":0,"width":800,"height":600,"name":"Network"},
		{"id":"r","type":"rectangle","x":10,"y":10,"width":100,"height":60,"strokeColor":"#1971c2","backgroundColor":"#123456","fillStyle":"hachure","frameId":"f","groupIds":["g1"],"roundness":{"type":3}},
		{"id":"rl","type":"text","x":20,"y":20,"width":80,"height":20,"text":"Router","containerId":"r","fontFamily":1},
		{"id":"e","type":"ellipse","x":300,"y":10,"width":80,"height":80,"backgroundColor":"#b2f2bb","groupIds":["g1"],"roundness":{"type":2}},
		{"id":"a","type":"arrow","x":110,"y":40,"width":190,"height":10,"points":[[0,0],[190,10]],"startBinding":{"elementId":"r"},"endBinding":{"elementId":"gone"},"roundness":{"type":2}},
		{"id":"t","type":"text","x":10,"y":200,"width":200,"height":30,"text":"code","fontFamily":3,"textAlign":"center"},
		{"id":"i","type":"image","x":400,"y":300,"width":50,"height":50,"fileId":"pic"},
		{"id":"x","type":"embeddable","x":0,"y":0,"width":10,"height":10},
		{"id":"d","type":"rectangle","x":0,"y":0,"width":1,"height":1,"isDeleted":true}],
		"files":{"pic":{"mimeType":"image/png","dataURL":"data:image/png;base64,` + exPNG + `"}}}`
	if _, err := s.ImportExcalidraw(ctx, reader, p.Slug, "", "X", "", []byte(drawing)); err == nil {
		t.Fatal("readers do not import")
	}
	if _, err := s.ImportExcalidraw(ctx, owner, p.Slug, "", "X", "", []byte(`{"type":"other"}`)); invalidKey(err) != "validation.import_excalidraw" {
		t.Fatalf("not excalidraw: %v", err)
	}
	res, err := s.ImportExcalidraw(ctx, owner, p.Slug, "", "Network", "Home", []byte(drawing))
	if err != nil || res.Document == nil || res.Images != 1 || res.Elements != 6 {
		t.Fatalf("import: %v %+v", err, res)
	}
	keys := []string{}
	for _, n := range res.Notes {
		keys = append(keys, n.Key)
	}
	if strings.Join(keys, ",") != "font,hatch,other" {
		t.Fatalf("notes: %+v", res.Notes)
	}
	var wb Whiteboard
	_ = json.Unmarshal(res.Document.Content, &wb)
	by := map[string]WBElement{}
	for _, e := range wb.Elements {
		by[e.Type] = e
	}
	frame, rect, arrow, img := by["frame"], by["rect"], by["arrow"], by["image"]
	if frame.Text != "Network" || rect.Text != "Router" || rect.Stroke != "blue" || rect.Fill != "#123456" || rect.Frame != frame.ID || len(rect.Groups) != 1 {
		t.Fatalf("rect: %+v frame %+v", rect, frame)
	}
	// Rounded corners come along for rectangles; ellipses have none.
	if rect.Corners != "round" || by["ellipse"].Corners != "" {
		t.Fatalf("roundness: rect %q ellipse %q", rect.Corners, by["ellipse"].Corners)
	}
	if by["ellipse"].Fill != "green" || by["text"].Align != "center" || by["text"].Text != "code" {
		t.Fatalf("ellipse/text: %+v", wb.Elements)
	}
	if arrow.Start == nil || arrow.Start.Element != rect.ID || arrow.End != nil || !arrow.Round {
		t.Fatalf("arrow bindings: %+v", arrow)
	}
	if f, err := s.DB.GetFile(ctx, img.File); err != nil || f.DocumentID != res.Document.ID || f.Mime != "image/png" {
		t.Fatalf("picture: %v %+v", err, f)
	}

	// A library: each item in a named frame, side by side.
	lib := `{"type":"excalidrawlib","version":2,"libraryItems":[
		{"name":"Server","elements":[{"id":"s","type":"rectangle","x":500,"y":500,"width":40,"height":80}]},
		{"name":"","elements":[{"id":"c","type":"ellipse","x":-20,"y":-20,"width":30,"height":30}]}]}`
	lr, err := s.ImportExcalidraw(ctx, owner, p.Slug, "", "", "", []byte(lib))
	if err != nil || !lr.Library || lr.Document.Title != "Excalidraw library" {
		t.Fatalf("library: %v %+v", err, lr)
	}
	var lw Whiteboard
	_ = json.Unmarshal(lr.Document.Content, &lw)
	frames := []string{}
	for _, e := range lw.Elements {
		if e.Type == "frame" {
			frames = append(frames, e.Text)
		} else if e.Frame == "" || e.X < 0 {
			t.Fatalf("items sit in their frames: %+v", e)
		}
	}
	if strings.Join(frames, ",") != "Server,Item 2" {
		t.Fatalf("frames: %v", frames)
	}

	// Replacing an existing board.
	if _, err := s.ImportExcalidraw(ctx, owner, p.Slug, lr.Document.Slug, "", "", []byte(drawing)); err != nil {
		t.Fatal(err)
	}
	if d, _ := s.Document(ctx, owner, p.Slug, lr.Document.Slug); !strings.Contains(string(d.Content), "Router") {
		t.Fatal("the board was replaced")
	}
	pg, _ := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Seite"})
	if _, err := s.ImportExcalidraw(ctx, owner, p.Slug, pg.Document.Slug, "", "", []byte(drawing)); invalidKey(err) != "validation.import_excalidraw_target" {
		t.Fatalf("only whiteboards: %v", err)
	}
}
