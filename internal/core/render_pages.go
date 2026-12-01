package core

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/phoedox/phoedox/internal/render"
	"github.com/phoedox/phoedox/internal/store"
)

// Pictures and PDFs of Phoedox pages made by the server-side browser
// (ADR-0095). It opens the page with a render pass of the person who asked:
// read-only, this project only, valid for two minutes.

// ErrRendererOff: the server-side browser is not on for this use.
var ErrRendererOff = errors.New("the server-side browser is off for this")

// renderReady is true once a render page has drawn everything.
const renderReady = `document.documentElement.dataset.ready === "1"`

// renderPage opens path (with query) on Phoedox for the actor and returns a
// picture (pdf false) or a PDF.
func (s *Service) renderPage(ctx context.Context, a Actor, use string, p store.Project, path string, o render.PageOptions, pdf bool) ([]byte, error) {
	r := s.renderer(ctx, use)
	if r == nil {
		return nil, ErrRendererOff
	}
	target := s.rendererTarget()
	if target == "" {
		return nil, errors.New("render: no address of Phoedox for the browser (PHOEDOX_RENDERER_TARGET or PHOEDOX_PUBLIC_URL)")
	}
	pass, err := s.newRenderPass(a.User.ID, []string{p.ID}, 2*time.Minute)
	if err != nil {
		return nil, err
	}
	o.Headers = map[string]string{"Authorization": "Bearer " + pass}
	if o.Ready == "" {
		o.Ready = renderReady
	}
	if pdf {
		return r.PDF(ctx, target+path, o)
	}
	return r.Page(ctx, target+path, o)
}

// viewportFor sizes a viewport for a w×h area: the long side 1568 px (what
// AI models look at without scaling down), at least 320 px on the short one.
func viewportFor(w, h float64) (int, int) {
	if w <= 0 || h <= 0 {
		return 1568, 1000
	}
	const long = 1568.0
	if w >= h {
		return int(long), int(math.Max(320, math.Round(long*h/w)))
	}
	return int(math.Max(320, math.Round(long*w/h))), int(long)
}

// BoardExactPNG draws a whiteboard (or one frame by id or title) with the
// real editor in the server-side browser.
func (s *Service) BoardExactPNG(ctx context.Context, a Actor, ref, docRef, frame string, dark bool) ([]byte, error) {
	if s.renderer(ctx, RenderBoards) == nil {
		return nil, ErrRendererOff
	}
	p, doc, wb, err := s.whiteboardDoc(ctx, a, ref, docRef, store.RoleReader)
	if err != nil {
		return nil, err
	}
	// The area decides the shape of the picture.
	x0, y0, x1, y1 := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	found := frame == ""
	for _, e := range wb.Elements {
		if frame != "" && e.ID != frame && !(e.Type == "frame" && e.Text == frame) {
			continue
		}
		found = true
		a0, b0, a1, b1 := elementBox(e)
		x0, y0, x1, y1 = math.Min(x0, a0), math.Min(y0, b0), math.Max(x1, a1), math.Max(y1, b1)
	}
	if !found {
		return nil, fmt.Errorf("%w: frame %q", ErrNotFound, frame)
	}
	w, h := viewportFor(x1-x0+80, y1-y0+80)
	q := url.Values{"frame": {frame}}
	if dark {
		q.Set("theme", "dark")
	}
	return s.renderPage(ctx, a, RenderBoards, p, "/render/wb/"+url.PathEscape(p.Slug)+"/"+url.PathEscape(doc.ID)+"?"+q.Encode(),
		render.PageOptions{W: w, H: h, Dark: dark}, false)
}

// AppExactPNG takes a picture of an app as it runs, in the server-side
// browser, and keeps it as the app's preview (what app_screenshot shows).
func (s *Service) AppExactPNG(ctx context.Context, a Actor, ref, docRef string, dark bool) ([]byte, error) {
	if s.renderer(ctx, RenderApps) == nil {
		return nil, ErrRendererOff
	}
	p, doc, err := s.docAccess(ctx, a, ref, docRef, store.RoleReader)
	if err != nil {
		return nil, err
	}
	if doc.Type != store.DocApp {
		return nil, invalid("validation.not_app", nil, "%s is not an app", docRef)
	}
	q := url.Values{}
	if dark {
		q.Set("theme", "dark")
	}
	return s.renderPage(ctx, a, RenderApps, p, "/render/app/"+url.PathEscape(p.Slug)+"/"+url.PathEscape(doc.ID)+"?"+q.Encode(),
		render.PageOptions{W: 1280, H: 800, Dark: dark}, false)
}

// PrintPDF prints pages of a project (doc: one page; category: a category;
// both empty: the whole project) as the print view shows them.
func (s *Service) PrintPDF(ctx context.Context, a Actor, ref, doc, category, lang string) ([]byte, string, error) {
	if s.renderer(ctx, RenderPDF) == nil {
		return nil, "", ErrRendererOff
	}
	p, err := s.project(ctx, a, ref, store.RoleReader)
	if err != nil {
		return nil, "", err
	}
	name := p.Name
	q := url.Values{"render": {"1"}}
	if doc != "" {
		_, d, err := s.docAccess(ctx, a, ref, doc, store.RoleReader)
		if err != nil {
			return nil, "", err
		}
		q.Set("doc", d.Slug)
		name = d.Title
	}
	if category != "" {
		q.Set("category", category)
		name = p.Name + " – " + category
	}
	if lang != "" {
		q.Set("lang", lang)
	}
	pdf, err := s.renderPage(ctx, a, RenderPDF, p, "/print/"+url.PathEscape(p.Slug)+"?"+q.Encode(), render.PageOptions{W: 1000, H: 1400}, true)
	return pdf, name, err
}

// RendererUses tells signed-in people which uses of the server-side browser
// are on (the print view offers the server PDF then).
func (s *Service) RendererUses(ctx context.Context) map[string]bool {
	out := map[string]bool{}
	for _, u := range renderUses {
		out[u] = s.renderer(ctx, u) != nil
	}
	return out
}

// BlockPictureOptions choose a block of a page and how its picture looks.
type BlockPictureOptions struct {
	// Block is the 1-based number of the block among the page's blocks that
	// can be pictured (diagrams, charts, plugin blocks, tables, code …).
	Block int
	// Match picks the first such block whose source or text contains it.
	Match string
	// Source draws a block without a page: its Markdown, e.g. a fenced
	// ```chart block (the project still decides entries and plugins).
	Source string
	// Format: png (default), jpeg, webp or svg.
	Format string
	// Background: transparent (default), light or dark.
	Background string
	// Ink, with a transparent background: colours for light (default) or
	// dark surfaces.
	Ink string
	// Scale of raster pictures, 1–3 (default 2).
	Scale int
}

// BlockPicture is a picture of one block.
type BlockPicture struct {
	Data   []byte
	Mime   string
	Width  int
	Height int
	// Kind of the block (mermaid, chart, gantt, table …) and how many blocks the page has.
	Kind   string
	Blocks []string
	// Vector: an SVG of shapes only (no embedded HTML).
	Vector bool
}

// BlockPictureOf draws one block of a page (or a block from its source) in
// the server-side browser, with the same export as "Export as image" in
// the web app.
func (s *Service) BlockPictureOf(ctx context.Context, a Actor, ref, docRef string, o BlockPictureOptions) (*BlockPicture, error) {
	if s.renderer(ctx, RenderBlocks) == nil {
		return nil, ErrRendererOff
	}
	if o.Format == "" {
		o.Format = "png"
	}
	if o.Background == "" {
		o.Background = "transparent"
	}
	if o.Ink == "" {
		o.Ink = "light"
	}
	if o.Scale == 0 {
		o.Scale = 2
	}
	if !slices.Contains([]string{"png", "jpeg", "webp", "svg"}, o.Format) || !slices.Contains([]string{"transparent", "light", "dark"}, o.Background) ||
		!slices.Contains([]string{"light", "dark"}, o.Ink) || o.Scale < 1 || o.Scale > 3 {
		return nil, invalid("validation.block_picture", nil, "format png|jpeg|webp|svg, background transparent|light|dark, ink light|dark, scale 1–3")
	}
	q := url.Values{"format": {o.Format}, "bg": {o.Background}, "scale": {strconv.Itoa(o.Scale)}}
	dark := o.Background == "dark" || (o.Background == "transparent" && o.Ink == "dark")
	if dark {
		q.Set("theme", "dark")
	}
	var p store.Project
	docID, hash := "_", ""
	if strings.TrimSpace(o.Source) != "" {
		pr, err := s.project(ctx, a, ref, store.RoleReader)
		if err != nil {
			return nil, err
		}
		p = pr
		hash = "#src=" + base64.RawURLEncoding.EncodeToString([]byte(o.Source))
	} else {
		pr, doc, err := s.docAccess(ctx, a, ref, docRef, store.RoleReader)
		if err != nil {
			return nil, err
		}
		if doc.Type != store.DocMarkdown {
			return nil, invalid("validation.block_picture_page", nil, "%s is not a page: block_picture draws blocks of pages", docRef)
		}
		p, docID = pr, doc.ID
		if o.Block > 0 {
			q.Set("n", strconv.Itoa(o.Block))
		}
		if o.Match != "" {
			q.Set("match", o.Match)
		}
	}
	path := "/render/block/" + url.PathEscape(p.Slug) + "/" + url.PathEscape(docID) + "?" + q.Encode() + hash
	r := s.renderer(ctx, RenderBlocks)
	target := s.rendererTarget()
	if target == "" {
		return nil, errors.New("render: no address of Phoedox for the browser (PHOEDOX_RENDERER_TARGET or PHOEDOX_PUBLIC_URL)")
	}
	pass, err := s.newRenderPass(a.User.ID, []string{p.ID}, 2*time.Minute)
	if err != nil {
		return nil, err
	}
	raw, err := r.Eval(ctx, target+path, render.PageOptions{W: 900, H: 1200, Dark: dark, Ready: renderReady,
		Headers: map[string]string{"Authorization": "Bearer " + pass}}, `window.__phxPicture || ""`)
	if err != nil {
		return nil, err
	}
	var out struct {
		Data   string   `json:"data"`
		Mime   string   `json:"mime"`
		W      int      `json:"w"`
		H      int      `json:"h"`
		Kind   string   `json:"kind"`
		Blocks []string `json:"blocks"`
		Vector bool     `json:"vector"`
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out.Data == "" {
		return nil, fmt.Errorf("render: the page made no picture")
	}
	i := strings.Index(out.Data, ",")
	data, err := base64.StdEncoding.DecodeString(out.Data[i+1:])
	if err != nil {
		return nil, fmt.Errorf("render: picture: %w", err)
	}
	return &BlockPicture{Data: data, Mime: out.Mime, Width: out.W, Height: out.H, Kind: out.Kind, Blocks: out.Blocks, Vector: out.Vector}, nil
}
