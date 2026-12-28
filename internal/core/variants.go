package core

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/phoedox/phoedox/internal/graph"
	"github.com/phoedox/phoedox/internal/store"
)

// Variants (ADR-0122): several versions of an app or a whiteboard live as
// one group in the sidebar, each variant a full page of its own under it
// (parent_id = the group). People switch between them as tabs, compare them
// side by side or as tiles, and choose one: that records a decision with the
// variants as options, the chosen one becomes a normal page and the group
// with the others is archived under the decision (hidden from the sidebar,
// each variant can be restored as a page). AI clients create variants with
// the variants parameter of create_app and the whiteboard tools; choosing
// stays with people, like deciding.

// VariantGroup is the content of a variants document.
type VariantGroup struct {
	Of          string `json:"of"` // app | whiteboard
	Description string `json:"description,omitempty"`
	// Chosen and Decision are maintained by the server once a variant was
	// chosen: the chosen variant's id and the decision that records it.
	Chosen   string `json:"chosen,omitempty"`
	Decision string `json:"decision,omitempty"`
	// Also are the variants chosen together with Chosen (a combination that
	// is kept, e.g. a light and a dark design).
	Also []string `json:"also,omitempty"`
	// Mix is the latest request to combine variants into a new one; the next
	// variant added to the group answers it (Done).
	Mix *MixRequest `json:"mix,omitempty"`
}

// MixRequest asks for a new variant that combines others.
type MixRequest struct {
	Variants []string   `json:"variants"` // ids
	Note     string     `json:"note"`     // what to take from which
	By       string     `json:"by,omitempty"`
	ByID     string     `json:"byId,omitempty"`
	At       store.Time `json:"at"`
	Done     string     `json:"done,omitempty"` // id of the variant that answers it
}

const maxMixNote = 4000

func variantsContent(g *VariantGroup) (store.JSON, string, error) {
	if g == nil || (g.Of != store.DocApp && g.Of != store.DocWhiteboard) {
		return nil, "", invalid("validation.variants_of", nil, "variants.of must be app or whiteboard")
	}
	g.Description = strings.TrimSpace(g.Description)
	b, _ := json.Marshal(g)
	return b, g.Description, nil
}

func groupOf(d store.Document) VariantGroup {
	var g VariantGroup
	_ = json.Unmarshal(d.Content, &g)
	return g
}

// Variant is one variant in a group.
type Variant struct {
	ID        string     `json:"id"`
	Slug      string     `json:"slug"`
	Title     string     `json:"title"`
	Type      string     `json:"type"`
	Label     string     `json:"label"` // A, B, C …
	UpdatedAt store.Time `json:"updatedAt"`
	// Archived: the group was decided and this variant was not chosen.
	Archived bool   `json:"archived,omitempty"`
	URL      string `json:"url,omitempty"`
	// Apps: when the preview picture was made (empty = none yet) and whether
	// it shows an older version.
	PreviewAt    string `json:"previewAt,omitempty"`
	PreviewStale bool   `json:"previewStale,omitempty"`
}

// VariantsView is a group with its variants.
type VariantsView struct {
	Group       store.Document `json:"group"`
	Of          string         `json:"of"`
	Description string         `json:"description,omitempty"`
	Variants    []Variant      `json:"variants"`
	// Chosen and Decision once a variant was chosen; then the group is
	// archived and the variants left in it can be restored as pages.
	Chosen *Variant `json:"chosen,omitempty"`
	// Also: further variants kept together with Chosen.
	Also     []Variant `json:"also,omitempty"`
	Decision string    `json:"decision,omitempty"`
	// Mix is the latest request to combine variants into a new one.
	Mix         *MixView `json:"mix,omitempty"`
	DecisionRef string   `json:"decisionRef,omitempty"`
	CanEdit     bool     `json:"canEdit"`
	URL         string   `json:"url,omitempty"`
}

// MixView is a mix request with the variants it names.
type MixView struct {
	Variants []Variant  `json:"variants"`
	Note     string     `json:"note"`
	By       string     `json:"by,omitempty"`
	At       store.Time `json:"at"`
	// Done is the variant that was added after the request, which answers it.
	Done *Variant `json:"done,omitempty"`
}

// variantLabel is A, B, … Z, AA, AB …
func variantLabel(i int) string {
	s := ""
	for i++; i > 0; i = (i - 1) / 26 {
		s = string(rune('A'+(i-1)%26)) + s
	}
	return s
}

const maxVariants = 26

type variantsCtxKey struct{}

// InVariants makes documents created with ctx variants in a group (id, slug
// or title; a group with that title is created when none exists). The
// whiteboard tools create their boards deep inside; this carries the
// variants parameter of the MCP tools there.
func InVariants(ctx context.Context, group string) context.Context {
	if strings.TrimSpace(group) == "" {
		return ctx
	}
	return context.WithValue(ctx, variantsCtxKey{}, strings.TrimSpace(group))
}

func variantsFrom(ctx context.Context) string {
	v, _ := ctx.Value(variantsCtxKey{}).(string)
	return v
}

// variantsMu keeps parallel calls of an AI client from creating the same
// group twice.
var variantsMu sync.Mutex

// variantGroupFor finds or creates the group a new document of type typ
// joins.
func (s *Service) variantGroupFor(ctx context.Context, a Actor, p store.Project, ref, typ, category string) (store.Document, error) {
	if typ != store.DocApp && typ != store.DocWhiteboard {
		return store.Document{}, invalid("validation.variants_type", map[string]any{"type": typ}, "only apps and whiteboards can be variants")
	}
	variantsMu.Lock()
	defer variantsMu.Unlock()
	check := func(g store.Document) (store.Document, error) {
		if g.Type != store.DocVariants {
			return g, invalid("validation.variants_group", map[string]any{"group": ref}, "%q is not a variants group", ref)
		}
		gc := groupOf(g)
		if gc.Of != typ {
			return g, invalid("validation.variants_type", map[string]any{"type": typ}, "the group %q holds %s variants", g.Title, gc.Of)
		}
		if gc.Chosen != "" {
			return g, invalid("validation.variants_decided", map[string]any{"group": g.Title}, "a variant of %q was already chosen", g.Title)
		}
		return g, nil
	}
	if g, err := s.DB.GetDocument(ctx, p.ID, ref); err == nil {
		return check(g)
	}
	groups, err := s.DB.ListDocuments(ctx, p.ID, store.DocFilter{Type: store.DocVariants, WithContent: true})
	if err != nil {
		return store.Document{}, err
	}
	for _, g := range groups {
		if strings.EqualFold(g.Title, ref) && groupOf(g).Chosen == "" {
			return check(g)
		}
	}
	res, err := s.createSlugged(ctx, a, p, DocumentInput{Type: store.DocVariants, Title: ref, Category: category, VariantGroup: &VariantGroup{Of: typ}})
	if err != nil {
		return store.Document{}, err
	}
	return *res.Document, nil
}

// variantDocs lists the variants of a group the actor may see, in order.
func (s *Service) variantDocs(ctx context.Context, a Actor, p store.Project, groupID string) ([]store.Document, error) {
	docs, err := s.DB.ListDocuments(ctx, p.ID, store.DocFilter{})
	if err != nil {
		return nil, err
	}
	see, err := s.docFilter(ctx, a, p)
	if err != nil {
		return nil, err
	}
	var out []store.Document
	for _, d := range docs {
		if d.ParentID == groupID && (d.Type == store.DocApp || d.Type == store.DocWhiteboard) && see(d.ID, d.Restricted) {
			out = append(out, d)
		}
	}
	slices.SortStableFunc(out, func(x, y store.Document) int {
		if x.Position != y.Position {
			return x.Position - y.Position
		}
		return x.CreatedAt.Compare(y.CreatedAt.Time)
	})
	return out, nil
}

func (s *Service) groupAccess(ctx context.Context, a Actor, ref, groupRef, need string) (store.Project, store.Document, error) {
	p, g, err := s.docAccess(ctx, a, ref, groupRef, need)
	if err != nil {
		return p, g, err
	}
	if g.Type != store.DocVariants {
		return p, g, invalid("validation.variants_group", map[string]any{"group": groupRef}, "%q is not a variants group", groupRef)
	}
	return p, g, nil
}

// Variants shows a group with its variants.
func (s *Service) Variants(ctx context.Context, a Actor, ref, groupRef string) (VariantsView, error) {
	p, g, err := s.groupAccess(ctx, a, ref, groupRef, store.RoleReader)
	if err != nil {
		return VariantsView{}, err
	}
	return s.variantsView(ctx, a, p, g)
}

func (s *Service) variantsView(ctx context.Context, a Actor, p store.Project, g store.Document) (VariantsView, error) {
	gc := groupOf(g)
	docs, err := s.variantDocs(ctx, a, p, g.ID)
	if err != nil {
		return VariantsView{}, err
	}
	g.Content = nil
	v := VariantsView{Group: g, Of: gc.Of, Description: gc.Description, Variants: []Variant{}, Decision: gc.Decision,
		CanEdit: rank[p.Role] >= rank[store.RoleEditor] && !s.readOnly(a, p), URL: s.docURL(p, g)}
	// Once chosen, the letters stay those of the decision's options.
	labels := map[string]string{}
	if gc.Decision != "" {
		if dec, err := s.DB.GetDocument(ctx, p.ID, gc.Decision); err == nil {
			var adr ADR
			_ = json.Unmarshal(dec.Content, &adr)
			for _, o := range adr.Options {
				label, ok := strings.CutPrefix(o.ID, "v")
				_, link, found := strings.Cut(o.Description, "[[")
				if !ok || !found {
					continue
				}
				slug, _, _ := strings.Cut(link, "|")
				slug, _, _ = strings.Cut(slug, "]]")
				labels[slug] = label
			}
		}
	}
	for i, d := range docs {
		label := variantLabel(i)
		if l, ok := labels[d.Slug]; ok {
			label = l
		}
		x := Variant{ID: d.ID, Slug: d.Slug, Title: d.Title, Type: d.Type, Label: label,
			UpdatedAt: d.UpdatedAt, Archived: gc.Chosen != "", URL: s.docURL(p, d)}
		if d.Type == "app" {
			if f, ok := s.appPreviewFile(ctx, p.ID, d.ID); ok {
				x.PreviewAt = f.CreatedAt.UTC().Format(time.RFC3339Nano)
				x.PreviewStale = f.Name != fmt.Sprintf("preview-v%d.png", d.Version)
			} else {
				x.PreviewStale = true
			}
		}
		v.Variants = append(v.Variants, x)
	}
	if gc.Chosen != "" {
		if d, err := s.DB.GetDocument(ctx, p.ID, gc.Chosen); err == nil {
			v.Chosen = &Variant{ID: d.ID, Slug: d.Slug, Title: d.Title, Type: d.Type, Label: labels[d.Slug], UpdatedAt: d.UpdatedAt, URL: s.docURL(p, d)}
		}
		for _, id := range gc.Also {
			if d, err := s.DB.GetDocument(ctx, p.ID, id); err == nil {
				v.Also = append(v.Also, Variant{ID: d.ID, Slug: d.Slug, Title: d.Title, Type: d.Type, Label: labels[d.Slug], UpdatedAt: d.UpdatedAt, URL: s.docURL(p, d)})
			}
		}
	}
	if m := gc.Mix; m != nil && gc.Chosen == "" {
		mv := &MixView{Variants: []Variant{}, Note: m.Note, By: m.By, At: m.At}
		for _, id := range m.Variants {
			if i := slices.IndexFunc(v.Variants, func(x Variant) bool { return x.ID == id }); i >= 0 {
				mv.Variants = append(mv.Variants, v.Variants[i])
			}
		}
		if i := slices.IndexFunc(v.Variants, func(x Variant) bool { return x.ID == m.Done }); m.Done != "" && i >= 0 {
			mv.Done = &v.Variants[i]
		}
		v.Mix = mv
	}
	if gc.Decision != "" {
		if d, err := s.DB.GetDocument(ctx, p.ID, gc.Decision); err == nil && d.Number > 0 {
			v.DecisionRef = fmt.Sprintf("ADR-%04d", d.Number)
		}
	}
	return v, nil
}

func (s *Service) docURL(p store.Project, d store.Document) string {
	if s.PublicURL == "" {
		return ""
	}
	return s.PublicURL + "/p/" + p.Slug + "/d/" + d.Slug
}

// AddVariantInput adds a variant to a group, as a copy of one of its
// variants (or of the page itself when it is not in a group yet).
type AddVariantInput struct {
	From  string `json:"from,omitempty"`  // variant to copy (id or slug); default: the last one
	Title string `json:"title,omitempty"` // default: the copied variant's title with the next letter
}

// AddVariantResult is the group after adding a variant.
type AddVariantResult struct {
	VariantsView
	Added store.Document `json:"added"`
}

// AddVariant copies an app or whiteboard as a new variant. Called on an app
// or whiteboard that is not in a group, it first makes a group of it (with
// its title, folder and place) and moves the page in as variant A.
func (s *Service) AddVariant(ctx context.Context, a Actor, ref, docRef string, in AddVariantInput) (AddVariantResult, error) {
	p, doc, err := s.docAccess(ctx, a, ref, docRef, store.RoleEditor)
	if err != nil {
		return AddVariantResult{}, err
	}
	if s.readOnly(a, p) {
		return AddVariantResult{}, ErrForbidden
	}
	group := doc
	switch doc.Type {
	case store.DocVariants:
		if groupOf(doc).Chosen != "" {
			return AddVariantResult{}, invalid("validation.variants_decided", map[string]any{"group": doc.Title}, "a variant of %q was already chosen", doc.Title)
		}
	case store.DocApp, store.DocWhiteboard:
		if doc.ParentID != "" {
			if g, err := s.DB.GetDocument(ctx, p.ID, doc.ParentID); err == nil && g.Type == store.DocVariants {
				group = g
				if in.From == "" {
					in.From = doc.ID
				}
				break
			}
			return AddVariantResult{}, invalid("validation.variants_type", map[string]any{"type": doc.Type}, "this page belongs to another page")
		}
		res, err := s.createSlugged(ctx, a, p, DocumentInput{Type: store.DocVariants, Title: doc.Title, Slug: doc.Slug + "-variants",
			Category: doc.Category, Position: doc.Position, VariantGroup: &VariantGroup{Of: doc.Type}})
		if err != nil {
			return AddVariantResult{}, err
		}
		group = *res.Document
		if err := s.DB.SetDocumentParent(ctx, doc.ID, group.ID, group.Category, 0); err != nil {
			return AddVariantResult{}, err
		}
		s.event(ctx, a, "variants.join", doc.ID, map[string]any{"group": group.ID})
		in.From = doc.ID
	default:
		return AddVariantResult{}, invalid("validation.variants_type", map[string]any{"type": doc.Type}, "only apps and whiteboards can have variants")
	}
	docs, err := s.variantDocs(ctx, a, p, group.ID)
	if err != nil {
		return AddVariantResult{}, err
	}
	if len(docs) == 0 {
		return AddVariantResult{}, invalid("validation.variant_unknown", nil, "the group has no variant to copy")
	}
	if len(docs) >= maxVariants {
		return AddVariantResult{}, invalid("validation.variants_many", map[string]any{"max": maxVariants}, "a group holds at most %d variants", maxVariants)
	}
	src := docs[len(docs)-1]
	if in.From != "" {
		i := slices.IndexFunc(docs, func(d store.Document) bool { return d.ID == in.From || d.Slug == in.From })
		if i < 0 {
			return AddVariantResult{}, invalid("validation.variant_unknown", nil, "%q is not a variant of this group", in.From)
		}
		src = docs[i]
	}
	full, err := s.DB.GetDocument(ctx, p.ID, src.ID)
	if err != nil {
		return AddVariantResult{}, err
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		title = group.Title + " " + variantLabel(len(docs))
	}
	vctx := InVariants(ctx, group.ID)
	var res DocResult
	switch full.Type {
	case store.DocApp:
		assets, _ := s.appAssets(ctx, p, full.ID)
		res, err = s.copyAppInto(vctx, a, p.Slug, title, group.Category, appOf(full), assets)
	default:
		wb := &Whiteboard{}
		_ = json.Unmarshal(full.Content, wb)
		res, err = s.createSlugged(vctx, a, p, DocumentInput{Type: store.DocWhiteboard, Title: title, Category: group.Category, Whiteboard: wb})
	}
	if err != nil {
		return AddVariantResult{}, err
	}
	if res.Document == nil {
		return AddVariantResult{}, ErrForbidden
	}
	s.event(ctx, a, "variants.add", res.Document.ID, map[string]any{"group": group.ID, "from": full.ID})
	if g, err := s.DB.GetDocument(ctx, p.ID, group.ID); err == nil {
		group = g // the new variant may have answered a mix request
	}
	v, err := s.variantsView(ctx, a, p, group)
	return AddVariantResult{VariantsView: v, Added: *res.Document}, err
}

// VariantChoice chooses a variant, or several that are kept together.
type VariantChoice struct {
	Variant  string   `json:"variant,omitempty"`  // id or slug
	Variants []string `json:"variants,omitempty"` // further variants kept together with it (a combination)
	Comment  string   `json:"comment,omitempty"`
}

// ChooseVariant records the choice as a decision with the variants as
// options, makes the chosen variants normal pages in the group's place and
// archives the group (with the other variants) under the decision. Several
// variants can be kept together (the decision then allows several options).
// Only people choose, like they decide.
func (s *Service) ChooseVariant(ctx context.Context, a Actor, ref, groupRef string, in VariantChoice) (VariantsView, error) {
	if a.Via == "mcp" || a.Plugin != "" || a.Restricted() || a.User.ID == "" {
		return VariantsView{}, ErrForbidden
	}
	p, g, err := s.groupAccess(ctx, a, ref, groupRef, store.RoleEditor)
	if err != nil {
		return VariantsView{}, err
	}
	if _, ok, err := s.canIn(ctx, a, ref, PermDecide); err != nil || !ok {
		return VariantsView{}, ErrForbidden
	}
	gc := groupOf(g)
	if gc.Chosen != "" {
		return VariantsView{}, invalid("validation.variants_decided", map[string]any{"group": g.Title}, "a variant of %q was already chosen", g.Title)
	}
	docs, err := s.variantDocs(ctx, a, p, g.ID)
	if err != nil {
		return VariantsView{}, err
	}
	var picked []int
	for _, ref := range append([]string{in.Variant}, in.Variants...) {
		if ref = strings.TrimSpace(ref); ref == "" {
			continue
		}
		i := slices.IndexFunc(docs, func(d store.Document) bool { return d.ID == ref || d.Slug == ref })
		if i < 0 {
			return VariantsView{}, invalid("validation.variant_unknown", nil, "%q is not a variant of this group", ref)
		}
		if !slices.Contains(picked, i) {
			picked = append(picked, i)
		}
	}
	if len(picked) == 0 {
		return VariantsView{}, invalid("validation.variant_unknown", nil, "no variant chosen")
	}
	slices.Sort(picked)
	chosen := docs[picked[0]]
	tx := variantTexts(p.MainLocale, a.User.Locale)
	opts := make([]ADROption, len(docs))
	for j, d := range docs {
		opts[j] = ADROption{ID: "v" + variantLabel(j), Title: variantLabel(j) + ": " + d.Title, Description: "[[" + d.Slug + "|" + d.Title + "]]"}
	}
	adr := ADR{Status: "proposed", Context: fmt.Sprintf(tx.context, len(docs), "[["+g.Slug+"|"+g.Title+"]]"), Options: opts}
	choices := make([]string, len(picked))
	for j, i := range picked {
		choices[j] = "v" + variantLabel(i)
	}
	if len(picked) > 1 {
		adr.Select = SelectMany
	}
	res, err := s.createSlugged(ctx, a, p, DocumentInput{Type: store.DocADR, Title: fmt.Sprintf(tx.title, g.Title), ADR: &adr})
	if err != nil {
		return VariantsView{}, err
	}
	dec := *res.Document
	di := DecideInput{Choice: choices[0], Comment: in.Comment}
	if len(choices) > 1 {
		di = DecideInput{Choices: choices, Comment: in.Comment}
	}
	if _, err := s.Decide(ctx, a, p.Slug, dec.ID, di); err != nil {
		return VariantsView{}, err
	}
	// The chosen variants take the group's place; the group goes under the
	// decision, out of the sidebar.
	gc.Also = nil
	for j, i := range picked {
		if err := s.DB.SetDocumentParent(ctx, docs[i].ID, "", g.Category, g.Position+j); err != nil {
			return VariantsView{}, err
		}
		if j > 0 {
			gc.Also = append(gc.Also, docs[i].ID)
		}
	}
	gc.Chosen, gc.Decision, gc.Mix = chosen.ID, dec.ID, nil
	b, _ := json.Marshal(gc)
	g.Content = b
	if g, err = s.DB.UpdateDocument(ctx, g, 0, a.String()); err != nil {
		return VariantsView{}, err
	}
	if err := s.DB.SetDocumentParent(ctx, g.ID, dec.ID, g.Category, g.Position); err != nil {
		return VariantsView{}, err
	}
	g.ParentID = dec.ID
	s.event(ctx, a, "variants.choose", g.ID, map[string]any{"variant": chosen.ID, "also": gc.Also, "decision": dec.ID, "count": len(docs)})
	return s.variantsView(ctx, a, p, g)
}

// MixInput asks for a new variant that combines several variants.
type MixInput struct {
	Variants []string `json:"variants"` // ids or slugs, at least two
	Note     string   `json:"note"`     // what to take from which
}

// MixVariants records a request to combine variants into a new one (by an
// AI client or a person). It replaces an earlier request; the next variant
// added to the group answers it. Nothing is chosen yet.
func (s *Service) MixVariants(ctx context.Context, a Actor, ref, groupRef string, in MixInput) (VariantsView, error) {
	p, g, err := s.groupAccess(ctx, a, ref, groupRef, store.RoleEditor)
	if err != nil {
		return VariantsView{}, err
	}
	if s.readOnly(a, p) {
		return VariantsView{}, ErrForbidden
	}
	gc := groupOf(g)
	if gc.Chosen != "" {
		return VariantsView{}, invalid("validation.variants_decided", map[string]any{"group": g.Title}, "a variant of %q was already chosen", g.Title)
	}
	note := strings.TrimSpace(in.Note)
	if note == "" {
		return VariantsView{}, invalid("validation.mix_note", nil, "say what to take from which variant")
	}
	if len([]rune(note)) > maxMixNote {
		return VariantsView{}, invalid("validation.mix_note_long", map[string]any{"max": maxMixNote}, "the note is too long")
	}
	docs, err := s.variantDocs(ctx, a, p, g.ID)
	if err != nil {
		return VariantsView{}, err
	}
	var ids []string
	for _, ref := range in.Variants {
		ref = strings.TrimSpace(ref)
		i := slices.IndexFunc(docs, func(d store.Document) bool { return d.ID == ref || d.Slug == ref })
		if i < 0 {
			return VariantsView{}, invalid("validation.variant_unknown", nil, "%q is not a variant of this group", ref)
		}
		if !slices.Contains(ids, docs[i].ID) {
			ids = append(ids, docs[i].ID)
		}
	}
	if len(ids) < 2 {
		return VariantsView{}, invalid("validation.mix_two", nil, "choose at least two variants to combine")
	}
	gc.Mix = &MixRequest{Variants: ids, Note: note, By: a.User.Name, ByID: a.User.ID, At: store.Now()}
	if g, err = s.saveGroup(ctx, a, g, gc); err != nil {
		return VariantsView{}, err
	}
	s.event(ctx, a, "variants.mix", g.ID, map[string]any{"variants": ids})
	return s.variantsView(ctx, a, p, g)
}

// CancelMix drops an open mix request.
func (s *Service) CancelMix(ctx context.Context, a Actor, ref, groupRef string) (VariantsView, error) {
	p, g, err := s.groupAccess(ctx, a, ref, groupRef, store.RoleEditor)
	if err != nil {
		return VariantsView{}, err
	}
	if s.readOnly(a, p) {
		return VariantsView{}, ErrForbidden
	}
	gc := groupOf(g)
	if gc.Mix != nil {
		gc.Mix = nil
		if g, err = s.saveGroup(ctx, a, g, gc); err != nil {
			return VariantsView{}, err
		}
		s.event(ctx, a, "variants.mix_cancel", g.ID, nil)
	}
	return s.variantsView(ctx, a, p, g)
}

func (s *Service) saveGroup(ctx context.Context, a Actor, g store.Document, gc VariantGroup) (store.Document, error) {
	b, _ := json.Marshal(gc)
	g.Content = b
	parent := g.ParentID
	g, err := s.DB.UpdateDocument(ctx, g, 0, a.String())
	g.ParentID = parent
	return g, err
}

// variantAdded answers an open mix request of the group a new variant joined.
func (s *Service) variantAdded(ctx context.Context, a Actor, p store.Project, groupID, docID string) {
	g, err := s.DB.GetDocument(ctx, p.ID, groupID)
	if err != nil || g.Type != store.DocVariants {
		return
	}
	gc := groupOf(g)
	if gc.Mix == nil || gc.Mix.Done != "" {
		return
	}
	gc.Mix.Done = docID
	if _, err := s.saveGroup(ctx, a, g, gc); err == nil {
		s.event(ctx, a, "variants.mix_done", g.ID, map[string]any{"variant": docID})
	}
}

// RestoreVariant makes a variant of a decided group a normal page again,
// next to the chosen one.
func (s *Service) RestoreVariant(ctx context.Context, a Actor, ref, groupRef, variantRef string) (store.Document, error) {
	p, g, err := s.groupAccess(ctx, a, ref, groupRef, store.RoleEditor)
	if err != nil {
		return store.Document{}, err
	}
	if s.readOnly(a, p) {
		return store.Document{}, ErrForbidden
	}
	if groupOf(g).Chosen == "" {
		return store.Document{}, invalid("validation.variants_open", nil, "no variant of %q was chosen yet", g.Title)
	}
	docs, err := s.variantDocs(ctx, a, p, g.ID)
	if err != nil {
		return store.Document{}, err
	}
	i := slices.IndexFunc(docs, func(d store.Document) bool { return d.ID == variantRef || d.Slug == variantRef })
	if i < 0 {
		return store.Document{}, invalid("validation.variant_unknown", nil, "%q is not a variant of this group", variantRef)
	}
	d := docs[i]
	if err := s.DB.SetDocumentParent(ctx, d.ID, "", g.Category, g.Position+1); err != nil {
		return store.Document{}, err
	}
	d.ParentID, d.Category, d.Position = "", g.Category, g.Position+1
	s.event(ctx, a, "variants.restore", d.ID, map[string]any{"group": g.ID})
	return d, nil
}

// createSlugged creates a document with a free slug from its title (or the
// given slug), adding -2, -3 … when it is taken.
func (s *Service) createSlugged(ctx context.Context, a Actor, p store.Project, in DocumentInput) (DocResult, error) {
	base := in.Slug
	if base == "" {
		base = graph.Slugify(in.Title)
	}
	in.Slug = base
	res, err := s.createDocument(ctx, a, p, in)
	for n := 2; errorsIsConflict(err) && n <= 50; n++ {
		in.Slug = fmt.Sprintf("%s-%d", base, n)
		res, err = s.createDocument(ctx, a, p, in)
	}
	if err == nil && res.Document == nil {
		err = ErrForbidden
	}
	return res, err
}

type variantText struct{ title, context string }

// variantTexts are the texts of the decision a choice records, in the
// project's main language (else the chooser's).
func variantTexts(locales ...string) variantText {
	for _, l := range locales {
		switch {
		case strings.HasPrefix(l, "de"):
			return variantText{title: "Variante für „%s“", context: "Zur Wahl standen %d Varianten von %s."}
		case l != "":
			return variantText{title: "Variant for \"%s\"", context: "There were %d variants of %s to choose from."}
		}
	}
	return variantText{title: "Variant for \"%s\"", context: "There were %d variants of %s to choose from."}
}
