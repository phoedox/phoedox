package plugins

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// HostAPI is the major version of the host API this server implements.
// The previous major version stays supported once a new one exists.
const HostAPI = "1"

// StoreKeys are the built-in trusted signing keys of store.phoedox.com
// ("keyid:base64", comma separated; published at
// https://store.phoedox.com/api/v1/keys). They verify plugin packages and
// plugin and instance licenses. Further keys come from PHOEDOX_PLUGIN_KEYS.
const StoreKeys = "store-2026:5K5i1OW+54l9an+hHNYIE3/3gsZS5omF654BYSREVe4="

// SupportedHostAPIs lists the host API versions plugins may target.
var SupportedHostAPIs = []string{"1"}

// Manifest mirrors phoedox-plugin.json (phoedox-sdk: schema,
// go/pdk/manifest.go). The host keeps its own copy so it does not depend on
// an SDK release; the tests use the same example manifest as the SDK.
type Manifest struct {
	// Type is plugin (default), theme or app (an app template); themes and
	// app templates are content without code that runs in Phoedox.
	Type        string  `json:"type,omitempty"`
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Version     string  `json:"version"`
	HostAPI     string  `json:"hostApi"`
	Engines     Engines `json:"engines"`
	Description string  `json:"description,omitempty"`
	// Icon (a Lucide name) and Category make the plugin's tile; Logo and
	// LogoDark are SVG files of the package shown instead (ADR-0090).
	Icon         string          `json:"icon,omitempty"`
	Category     string          `json:"category,omitempty"`
	Logo         string          `json:"logo,omitempty"`
	LogoDark     string          `json:"logoDark,omitempty"`
	Backend      *Backend        `json:"backend,omitempty"`
	Frontend     *Frontend       `json:"frontend,omitempty"`
	CriticalPath bool            `json:"criticalPath,omitempty"`
	Contributes  Contributes     `json:"contributes,omitempty"`
	Permissions  []string        `json:"permissions,omitempty"`
	License      json.RawMessage `json:"license,omitempty"`
}

type Engines struct {
	Phoedox string `json:"phoedox"`
}

type Backend struct {
	Wasm     string `json:"wasm"`
	MemoryMB int    `json:"memoryMb,omitempty"`
}

type Frontend struct {
	Module string `json:"module"`
}

type Contributes struct {
	Kinds     []KindDef     `json:"kinds,omitempty"`
	Relations []RelationDef `json:"relations,omitempty"`
	MCPTools  []ToolDef     `json:"mcpTools,omitempty"`
	Events    []string      `json:"events,omitempty"`
	// Blocks are content block kinds for pages (ADR-0086): the backend
	// export block_render draws them, an optional element makes them
	// interactive.
	Blocks []BlockDef `json:"blocks,omitempty"`
	// Settings is a JSON Schema file of the plugin's options per project;
	// owners set them, the backend reads them with settings.get.
	Settings string `json:"settings,omitempty"`
	// Pages are page templates in the "new page" type picker and Importers
	// entries of the import dialog (ADR-0098).
	Pages     []PageDef     `json:"pages,omitempty"`
	Importers []ImporterDef `json:"importers,omitempty"`
	// DocumentTypes are document types of the plugin (ADR-0087): the
	// frontend element edits and shows them, the optional backend exports
	// doc_validate (checks content) and doc_render (a picture for
	// publications, print and readers without plugin code).
	DocumentTypes []DocTypeDef `json:"documentTypes,omitempty"`

	// Tabs are tabs of a project, Screens full-screen views and
	// DocumentActions buttons on documents that open a screen (ADR-0087).
	Tabs            []TabDef       `json:"tabs,omitempty"`
	Screens         []ScreenDef    `json:"screens,omitempty"`
	DocumentActions []DocActionDef `json:"documentActions,omitempty"`
}

// DocTypeDef is a document type a plugin adds. Its documents keep their
// content as JSON; the element gets it and sends changes back.
type DocTypeDef struct {
	ID          string           `json:"id"`
	Label       string           `json:"label"`
	Description string           `json:"description,omitempty"`
	Icon        string           `json:"icon,omitempty"`
	Element     string           `json:"element"`
	I18n        map[string]Texts `json:"i18n,omitempty"`
	// Wide: the element uses the full width of the page (like boards).
	Wide bool `json:"wide,omitempty"`
	// Drafts: people edit in a shared draft and publish it (live editing
	// with several people, review); the element gets the draft's content.
	Drafts bool `json:"drafts,omitempty"`
}

// Texts are a label and description in another language.
type Texts struct {
	Label       string `json:"label,omitempty"`
	Description string `json:"description,omitempty"`
}

// PageDef is a page template: a Markdown page created from Template;
// {{entity:<kind>}} asks for an entry of that kind and becomes its slug.
type PageDef struct {
	ID          string           `json:"id"`
	Label       string           `json:"label"`
	Description string           `json:"description,omitempty"`
	Icon        string           `json:"icon,omitempty"`
	Template    string           `json:"template"`
	I18n        map[string]Texts `json:"i18n,omitempty"`
	// Preview and PreviewDark are pictures in the package for the picker.
	Preview     string `json:"preview,omitempty"`
	PreviewDark string `json:"previewDark,omitempty"`
}

// ImporterDef is an entry of the import dialog; Tool is called with
// {content, filename, dry_run}.
type ImporterDef struct {
	ID          string           `json:"id"`
	Label       string           `json:"label"`
	Description string           `json:"description,omitempty"`
	Icon        string           `json:"icon,omitempty"`
	Accept      []string         `json:"accept,omitempty"`
	Sources     []string         `json:"sources,omitempty"`
	Tool        string           `json:"tool"`
	I18n        map[string]Texts `json:"i18n,omitempty"`
}

// MaxTemplate is the largest page template in bytes.
const MaxTemplate = 64 << 10

// EntityPlaceholder finds {{entity:<kind>}} in a page template.
var EntityPlaceholder = regexp.MustCompile(`\{\{entity:([^}]*)\}\}`)

// BlockDef is a content block kind of a plugin.
type BlockDef struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Icon    string `json:"icon,omitempty"`
	Element string `json:"element,omitempty"`
	Board   bool   `json:"board,omitempty"`
	// Live: on whiteboards the element runs, not only the picture (polls).
	Live bool `json:"live,omitempty"`
	// Size is the first size on a whiteboard.
	Size    *BlockSize `json:"size,omitempty"`
	Example string     `json:"example,omitempty"`
}

// BlockSize is a block's size on a whiteboard.
type BlockSize struct {
	W int `json:"w"`
	H int `json:"h"`
}

type KindDef struct {
	ID     string `json:"id"`
	Schema string `json:"schema,omitempty"`
	Icon   string `json:"icon,omitempty"`
}

type RelationDef struct {
	ID   string   `json:"id"`
	From []string `json:"from"`
	To   []string `json:"to"`
	Card string   `json:"card,omitempty"`
}

type ToolDef struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Input       string `json:"input,omitempty"` // JSON Schema file in the package
	// Control marks tools that act on the physical world: only editors run
	// them, and AI calls become suggestions a person confirms.
	Control bool `json:"control,omitempty"`
	// TimeoutSec limits one call (1–60 s, default: the runtime timeout).
	TimeoutSec int `json:"timeoutSec,omitempty"`
	// Target names the entry a control tool acts on: owners can share that
	// device and allow AI control for it (ADR-0050).
	Target *ToolTarget `json:"target,omitempty"`
}

// ToolTarget points from a tool argument to an entry: without Attr the
// argument is the slug of an entry of a kind the plugin contributes, with
// Attr it matches that attribute of any entry.
type ToolTarget struct {
	Arg  string `json:"arg"`
	Attr string `json:"attr,omitempty"`
}

var (
	argRe     = regexp.MustCompile(`^[a-z_][a-z0-9_]*$`)
	idRe      = regexp.MustCompile(`^[a-z0-9]+(\.[a-z0-9-]+)+$`)
	semverRe  = regexp.MustCompile(`^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`)
	permRe    = regexp.MustCompile(`^(graph|docs|assets|events|ai|ha):(read|write|use|emit|control)(:[a-z0-9_,]+)?$|^graph:link$|^notify:send$|^net:fetch:[a-z0-9.-]+$|^secrets:[a-z0-9_]+$`)
	kindRe    = regexp.MustCompile(`^[a-z][a-z0-9_]{0,39}$`)
	blockRe   = regexp.MustCompile(`^[a-z][a-z0-9]{1,29}$`)
	pageRe    = regexp.MustCompile(`^[a-z][a-z0-9-]{1,39}$`)
	previewRe = regexp.MustCompile(`^[A-Za-z0-9_-][A-Za-z0-9._/-]*\.(svg|png|webp)$`)
	acceptRe  = regexp.MustCompile(`^\.[a-z0-9]{1,10}$`)
	langRe    = regexp.MustCompile(`^[a-z]{2}(-[A-Z]{2})?$`)
	elementRe = regexp.MustCompile(`^phx-[a-z0-9]+(-[a-z0-9]+)*$`)
	toolRe    = regexp.MustCompile(`^[a-z0-9]+([._-][a-z0-9]+)*$`)
	iconRe    = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)
	logoRe    = regexp.MustCompile(`^[A-Za-z0-9_-][A-Za-z0-9._-]*\.svg$`)
	maxMemory = 256
)

// Categories of plugins (manifest category, phoedox-sdk pdk.Categories).
var Categories = []string{"home", "network", "servers", "cloud", "monitoring", "development", "records", "blocks", "other"}

// MinSchedule is the shortest interval a plugin may be woken up at.
const MinSchedule = 30 * time.Second

// ParseManifest decodes and validates a manifest.
func ParseManifest(data []byte) (Manifest, error) {
	var m Manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return m, fmt.Errorf("manifest: %w", err)
	}
	return m, m.Validate()
}

// Item types of store packages.
const (
	TypePlugin = "plugin"
	TypeTheme  = "theme"
	TypeApp    = "app"
)

// Kind is the item type; an empty type is a plugin.
func (m Manifest) Kind() string {
	if m.Type == "" {
		return TypePlugin
	}
	return m.Type
}

// Validate checks the fields the host relies on.
func (m Manifest) Validate() error {
	switch m.Kind() {
	case TypePlugin:
	case TypeTheme, TypeApp:
		if m.Backend != nil || m.Frontend != nil || len(m.Permissions) > 0 || m.CriticalPath ||
			len(m.Contributes.Kinds) > 0 || len(m.Contributes.Relations) > 0 || len(m.Contributes.MCPTools) > 0 || len(m.Contributes.Events) > 0 {
			return fmt.Errorf("manifest: themes and app templates have no backend, frontend, permissions or contributions")
		}
	default:
		return fmt.Errorf("manifest: type %q must be plugin, theme or app", m.Type)
	}
	switch {
	case !idRe.MatchString(m.ID):
		return fmt.Errorf("manifest: id %q must be reverse-DNS like de.example.ups", m.ID)
	case m.Name == "":
		return fmt.Errorf("manifest: name is required")
	case !semverRe.MatchString(m.Version):
		return fmt.Errorf("manifest: version %q is not SemVer", m.Version)
	case m.HostAPI == "" && m.Kind() == TypePlugin:
		return fmt.Errorf("manifest: hostApi is required")
	case m.Engines.Phoedox == "":
		return fmt.Errorf("manifest: engines.phoedox is required")
	}
	if _, err := ParseRange(m.Engines.Phoedox); err != nil {
		return fmt.Errorf("manifest: engines.phoedox: %w", err)
	}
	if m.Backend != nil && (m.Backend.MemoryMB < 0 || m.Backend.MemoryMB > maxMemory) {
		return fmt.Errorf("manifest: backend.memoryMb must be between 1 and %d", maxMemory)
	}
	for _, p := range m.Permissions {
		if !permRe.MatchString(p) {
			return fmt.Errorf("manifest: unknown permission %q", p)
		}
	}
	for _, k := range m.Contributes.Kinds {
		if !kindRe.MatchString(k.ID) {
			return fmt.Errorf("manifest: kind %q must be lowercase letters, digits and _", k.ID)
		}
	}
	for _, t := range m.Contributes.MCPTools {
		if !toolRe.MatchString(t.Name) || len(t.Name) > 60 {
			return fmt.Errorf("manifest: tool name %q is invalid", t.Name)
		}
		if t.TimeoutSec < 0 || t.TimeoutSec > 60 {
			return fmt.Errorf("manifest: tool %s: timeoutSec must be between 1 and 60", t.Name)
		}
		if t.Target != nil && (!argRe.MatchString(t.Target.Arg) || (t.Target.Attr != "" && !argRe.MatchString(t.Target.Attr)) || !t.Control) {
			return fmt.Errorf("manifest: tool %s: target needs control and arg/attr of lowercase letters, digits and _", t.Name)
		}
	}
	for _, b := range m.Contributes.Blocks {
		switch {
		case !blockRe.MatchString(b.ID):
			return fmt.Errorf("manifest: block %q must be 2–30 lowercase letters and digits", b.ID)
		case strings.TrimSpace(b.Label) == "" || utf8.RuneCountInString(b.Label) > 60:
			return fmt.Errorf("manifest: block %s needs a label of at most 60 characters", b.ID)
		case b.Element != "" && !elementRe.MatchString(b.Element):
			return fmt.Errorf("manifest: block %s: element %q must be phx-<name>", b.ID, b.Element)
		case b.Element != "" && m.Frontend == nil:
			return fmt.Errorf("manifest: block %s has an element but the plugin has no frontend", b.ID)
		case m.Backend == nil:
			return fmt.Errorf("manifest: block %s needs a backend that exports block_render", b.ID)
		case len(b.Example) > 4096:
			return fmt.Errorf("manifest: block %s: example longer than 4096 bytes", b.ID)
		case b.Live && (!b.Board || b.Element == ""):
			return fmt.Errorf("manifest: block %s: live needs board and an element", b.ID)
		case b.Size != nil && (b.Size.W < 80 || b.Size.W > 2000 || b.Size.H < 80 || b.Size.H > 2000):
			return fmt.Errorf("manifest: block %s: size must be 80–2000 wide and high", b.ID)
		}
	}
	if err := m.validatePages(); err != nil {
		return err
	}
	for _, e := range m.Contributes.Events {
		if _, _, err := ParseEvent(e); err != nil {
			return err
		}
	}
	if m.Icon != "" && (len(m.Icon) > 40 || !iconRe.MatchString(m.Icon)) {
		return fmt.Errorf("manifest: icon %q must be a Lucide name like battery-charging", m.Icon)
	}
	if m.Category != "" && !slices.Contains(Categories, m.Category) {
		return fmt.Errorf("manifest: category %q must be one of %s", m.Category, strings.Join(Categories, ", "))
	}
	for _, l := range []string{m.Logo, m.LogoDark} {
		if l != "" && !logoRe.MatchString(l) {
			return fmt.Errorf("manifest: logo %q must be an SVG file at the package root, like logo.svg", l)
		}
	}
	if m.LogoDark != "" && m.Logo == "" {
		return fmt.Errorf("manifest: logoDark needs logo")
	}
	return nil
}

// LogoFiles are the logo files the manifest names.
func (m Manifest) LogoFiles() []string {
	var out []string
	for _, l := range []string{m.Logo, m.LogoDark} {
		if l != "" {
			out = append(out, l)
		}
	}
	return out
}

// Supported tells whether this server can run the plugin.
func (m Manifest) Supported(serverVersion string) error {
	if m.Kind() == TypePlugin && !slices.Contains(SupportedHostAPIs, m.HostAPI) {
		return fmt.Errorf("plugin needs host API %s, this server offers %s", m.HostAPI, strings.Join(SupportedHostAPIs, ", "))
	}
	r, err := ParseRange(m.Engines.Phoedox)
	if err != nil {
		return err
	}
	if !r.Match(serverVersion) {
		return fmt.Errorf("plugin needs Phoedox %s, this server is %s", m.Engines.Phoedox, serverVersion)
	}
	return nil
}

// Has tells whether the manifest requests exactly this permission.
func (m Manifest) Has(perm string) bool {
	return slices.Contains(m.Permissions, perm)
}

// CanRead tells whether area:read (or more) was granted.
func (m Manifest) CanRead(area string) bool {
	for _, p := range m.Permissions {
		if p == area+":read" || p == area+":write" || strings.HasPrefix(p, area+":write:") {
			return true
		}
	}
	return false
}

// CanWriteKind tells whether the plugin may change entities of a kind:
// "graph:write" allows every kind, "graph:write:a,b" only the listed ones.
func (m Manifest) CanWriteKind(kind string) bool {
	for _, p := range m.Permissions {
		if p == "graph:write" {
			return true
		}
		if rest, ok := strings.CutPrefix(p, "graph:write:"); ok && slices.Contains(strings.Split(rest, ","), kind) {
			return true
		}
	}
	return false
}

// CanLink tells whether the plugin may link and unlink any entries
// ("graph:link", e.g. a floor plan puts devices into rooms); it does not
// change the entries themselves.
func (m Manifest) CanLink(kind string) bool {
	return m.Has("graph:link") || m.CanWriteKind(kind)
}

// CanWriteDoc tells whether the plugin may write documents of a type:
// "docs:write" allows every type, "docs:write:a,b" only the listed ones.
func (m Manifest) CanWriteDoc(typ string) bool {
	for _, p := range m.Permissions {
		if p == "docs:write" {
			return true
		}
		if rest, ok := strings.CutPrefix(p, "docs:write:"); ok && slices.Contains(strings.Split(rest, ","), typ) {
			return true
		}
	}
	return false
}

// CanFetch tells whether the plugin may call a host.
func (m Manifest) CanFetch(host string) bool {
	return m.Has("net:fetch:" + strings.ToLower(host))
}

// CanSecret tells whether the plugin may read a secret.
func (m Manifest) CanSecret(name string) bool {
	return m.Has("secrets:" + name)
}

// Secrets lists the secrets the plugin asks for.
func (m Manifest) Secrets() []string {
	var out []string
	for _, p := range m.Permissions {
		if name, ok := strings.CutPrefix(p, "secrets:"); ok {
			out = append(out, name)
		}
	}
	return out
}

// Schedule is the shortest "schedule:every=…" interval (0 = none).
func (m Manifest) Schedule() time.Duration {
	var best time.Duration
	for _, e := range m.Contributes.Events {
		if kind, every, err := ParseEvent(e); err == nil && kind == "schedule" && (best == 0 || every < best) {
			best = every
		}
	}
	return best
}

// Subscribes tells whether the plugin wants an event type
// ("entity.updated", "entity.*", "*").
func (m Manifest) Subscribes(typ string) bool {
	for _, e := range m.Contributes.Events {
		if kind, _, err := ParseEvent(e); err != nil || kind == "schedule" {
			continue
		}
		if e == "*" || e == typ || (strings.HasSuffix(e, ".*") && strings.HasPrefix(typ, strings.TrimSuffix(e, "*"))) {
			return true
		}
	}
	return false
}

var eventRe = regexp.MustCompile(`^(\*|[a-z_]+\.(\*|[a-z_]+))$`)

// ParseEvent checks one entry of contributes.events: either
// "schedule:every=<duration>" or an event type pattern.
func ParseEvent(e string) (kind string, every time.Duration, err error) {
	if rest, ok := strings.CutPrefix(e, "schedule:every="); ok {
		d, err := time.ParseDuration(rest)
		if err != nil || d < MinSchedule {
			return "", 0, fmt.Errorf("manifest: event %q needs a duration of at least %s", e, MinSchedule)
		}
		return "schedule", d, nil
	}
	if !eventRe.MatchString(e) {
		return "", 0, fmt.Errorf("manifest: unknown event %q", e)
	}
	return "event", 0, nil
}

// Version is a parsed SemVer version (pre-release only compared as a whole).
type Version struct {
	Major, Minor, Patch int
	Pre                 string
}

// ParseVersion reads "1.2.3" or "v1.2.3-rc.1".
func ParseVersion(s string) (Version, error) {
	s = strings.TrimPrefix(strings.TrimSpace(s), "v")
	core, pre, _ := strings.Cut(s, "-")
	core, _, _ = strings.Cut(core, "+")
	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return Version{}, fmt.Errorf("version %q is not SemVer", s)
	}
	var n [3]int
	for i, p := range parts {
		v, err := strconv.Atoi(p)
		if err != nil || v < 0 {
			return Version{}, fmt.Errorf("version %q is not SemVer", s)
		}
		n[i] = v
	}
	return Version{n[0], n[1], n[2], pre}, nil
}

// Compare returns -1, 0 or 1. A pre-release sorts before its release.
func (v Version) Compare(o Version) int {
	for _, d := range [][2]int{{v.Major, o.Major}, {v.Minor, o.Minor}, {v.Patch, o.Patch}} {
		if d[0] != d[1] {
			if d[0] < d[1] {
				return -1
			}
			return 1
		}
	}
	switch {
	case v.Pre == o.Pre:
		return 0
	case v.Pre == "":
		return 1
	case o.Pre == "":
		return -1
	case v.Pre < o.Pre:
		return -1
	default:
		return 1
	}
}

// CompareVersions compares two version strings; invalid ones sort first.
func CompareVersions(a, b string) int {
	va, ea := ParseVersion(a)
	vb, eb := ParseVersion(b)
	switch {
	case ea != nil && eb != nil:
		return strings.Compare(a, b)
	case ea != nil:
		return -1
	case eb != nil:
		return 1
	}
	return va.Compare(vb)
}

// Range is a list of comparators that must all match (">=1.4.0 <2.0.0").
type Range []comparator

type comparator struct {
	op string
	v  Version
}

// ParseRange reads space separated comparators with >=, >, <=, <, = or none.
func ParseRange(s string) (Range, error) {
	var r Range
	for _, f := range strings.Fields(s) {
		op := ""
		for _, o := range []string{">=", "<=", ">", "<", "="} {
			if strings.HasPrefix(f, o) {
				op = o
				break
			}
		}
		v, err := ParseVersion(strings.TrimPrefix(f, op))
		if err != nil {
			return nil, err
		}
		if op == "" {
			op = "="
		}
		r = append(r, comparator{op, v})
	}
	if len(r) == 0 {
		return nil, fmt.Errorf("empty version range")
	}
	return r, nil
}

// Match tells whether a server version lies in the range. Development builds
// ("dev" or anything that is not SemVer) match every range.
func (r Range) Match(version string) bool {
	v, err := ParseVersion(version)
	if err != nil {
		return true
	}
	v.Pre = "" // a release candidate of 1.4.0 counts as 1.4.0
	for _, c := range r {
		d := v.Compare(c.v)
		ok := map[string]bool{">=": d >= 0, ">": d > 0, "<=": d <= 0, "<": d < 0, "=": d == 0}[c.op]
		if !ok {
			return false
		}
	}
	return true
}

// validatePages checks page templates and importers (ADR-0098); the same
// rules as the SDK.
func (m Manifest) validatePages() error {
	texts := func(what, id, label, desc, icon string, i18n map[string]Texts) error {
		switch {
		case strings.TrimSpace(label) == "" || utf8.RuneCountInString(label) > 60:
			return fmt.Errorf("manifest: %s %s needs a label of at most 60 characters", what, id)
		case utf8.RuneCountInString(desc) > 200:
			return fmt.Errorf("manifest: %s %s: description longer than 200 characters", what, id)
		case icon != "" && (len(icon) > 40 || !iconRe.MatchString(icon)):
			return fmt.Errorf("manifest: %s %s: icon %q must be a Lucide name", what, id, icon)
		}
		for lang, t := range i18n {
			if !langRe.MatchString(lang) || utf8.RuneCountInString(t.Label) > 60 || utf8.RuneCountInString(t.Description) > 200 {
				return fmt.Errorf("manifest: %s %s: i18n %q needs a language code and texts of at most 60/200 characters", what, id, lang)
			}
		}
		return nil
	}
	seen := map[string]bool{}
	for _, p := range m.Contributes.Pages {
		if !pageRe.MatchString(p.ID) || seen["p:"+p.ID] {
			return fmt.Errorf("manifest: page %q must be a unique id of 2–40 lowercase letters, digits and -", p.ID)
		}
		seen["p:"+p.ID] = true
		if err := texts("page", p.ID, p.Label, p.Description, p.Icon, p.I18n); err != nil {
			return err
		}
		if strings.TrimSpace(p.Template) == "" || len(p.Template) > MaxTemplate {
			return fmt.Errorf("manifest: page %s needs a template of at most %d bytes", p.ID, MaxTemplate)
		}
		for _, f := range []string{p.Preview, p.PreviewDark} {
			if f != "" && (!previewRe.MatchString(f) || strings.Contains(f, "..")) {
				return fmt.Errorf("manifest: page %s: preview %q must be an SVG, PNG or WebP file in the package", p.ID, f)
			}
		}
		if p.PreviewDark != "" && p.Preview == "" {
			return fmt.Errorf("manifest: page %s: previewDark needs preview", p.ID)
		}
		for _, e := range EntityPlaceholder.FindAllStringSubmatch(p.Template, -1) {
			if !kindRe.MatchString(e[1]) {
				return fmt.Errorf("manifest: page %s: {{entity:%s}} must name a kind", p.ID, e[1])
			}
		}
	}
	for _, d := range m.Contributes.DocumentTypes {
		switch {
		case !blockRe.MatchString(d.ID) || seen["d:"+d.ID]:
			return fmt.Errorf("manifest: document type %q must be a unique id of 2–30 lowercase letters and digits", d.ID)
		case !elementRe.MatchString(d.Element):
			return fmt.Errorf("manifest: document type %s: element %q must be phx-<name>", d.ID, d.Element)
		case m.Frontend == nil:
			return fmt.Errorf("manifest: document type %s needs a frontend that defines %s", d.ID, d.Element)
		}
		seen["d:"+d.ID] = true
		if err := texts("document type", d.ID, d.Label, d.Description, d.Icon, d.I18n); err != nil {
			return err
		}
	}
	for _, tb := range m.Contributes.Tabs {
		switch {
		case !blockRe.MatchString(tb.ID) || seen["t:"+tb.ID]:
			return fmt.Errorf("manifest: tab %q must be a unique id of 2–30 lowercase letters and digits", tb.ID)
		case !elementRe.MatchString(tb.Element):
			return fmt.Errorf("manifest: tab %s: element %q must be phx-<name>", tb.ID, tb.Element)
		case m.Frontend == nil:
			return fmt.Errorf("manifest: tab %s needs a frontend that defines %s", tb.ID, tb.Element)
		}
		seen["t:"+tb.ID] = true
		if err := texts("tab", tb.ID, tb.Label, tb.Description, tb.Icon, tb.I18n); err != nil {
			return err
		}
	}
	for _, sc := range m.Contributes.Screens {
		switch {
		case !blockRe.MatchString(sc.ID) || seen["s:"+sc.ID]:
			return fmt.Errorf("manifest: screen %q must be a unique id of 2–30 lowercase letters and digits", sc.ID)
		case !elementRe.MatchString(sc.Element):
			return fmt.Errorf("manifest: screen %s: element %q must be phx-<name>", sc.ID, sc.Element)
		case m.Frontend == nil:
			return fmt.Errorf("manifest: screen %s needs a frontend that defines %s", sc.ID, sc.Element)
		}
		seen["s:"+sc.ID] = true
		if err := texts("screen", sc.ID, sc.Label, sc.Description, sc.Icon, sc.I18n); err != nil {
			return err
		}
	}
	for _, da := range m.Contributes.DocumentActions {
		if !pageRe.MatchString(da.ID) || seen["a:"+da.ID] {
			return fmt.Errorf("manifest: document action %q must be a unique id of 2–40 lowercase letters, digits and -", da.ID)
		}
		seen["a:"+da.ID] = true
		if !seen["s:"+da.Screen] {
			return fmt.Errorf("manifest: document action %s: screen %q is not one of the plugin's screens", da.ID, da.Screen)
		}
		if err := texts("document action", da.ID, da.Label, "", da.Icon, da.I18n); err != nil {
			return err
		}
	}
	for _, im := range m.Contributes.Importers {
		if !pageRe.MatchString(im.ID) || seen["i:"+im.ID] {
			return fmt.Errorf("manifest: importer %q must be a unique id of 2–40 lowercase letters, digits and -", im.ID)
		}
		seen["i:"+im.ID] = true
		if err := texts("importer", im.ID, im.Label, im.Description, im.Icon, im.I18n); err != nil {
			return err
		}
		if !slices.ContainsFunc(m.Contributes.MCPTools, func(t ToolDef) bool { return t.Name == im.Tool }) {
			return fmt.Errorf("manifest: importer %s: tool %q is not one of the plugin's mcpTools", im.ID, im.Tool)
		}
		if len(im.Accept) > 10 || len(im.Sources) > 2 {
			return fmt.Errorf("manifest: importer %s: at most 10 file endings and 2 sources", im.ID)
		}
		for _, a := range im.Accept {
			if !acceptRe.MatchString(a) {
				return fmt.Errorf("manifest: importer %s: %q must be a file ending like .json", im.ID, a)
			}
		}
		for _, src := range im.Sources {
			if src != "file" && src != "url" {
				return fmt.Errorf("manifest: importer %s: source %q must be file or url", im.ID, src)
			}
		}
	}
	return nil
}

// TabDef is a tab of a project (ADR-0087): an entry in the project's
// navigation that shows the element as a page of the project (route
// /p/<project>/t/<id>). The element gets the property project.
type TabDef struct {
	ID          string           `json:"id"`
	Label       string           `json:"label"`
	Description string           `json:"description,omitempty"`
	Icon        string           `json:"icon,omitempty"`
	Element     string           `json:"element"`
	I18n        map[string]Texts `json:"i18n,omitempty"`
}

// ScreenDef is a full-screen view without the app around it (ADR-0087,
// e.g. a wall display): route /x/<project>/<id>/<rest>. The element gets
// project, path (the rest of the address) and params (the query).
type ScreenDef struct {
	ID          string           `json:"id"`
	Label       string           `json:"label"`
	Description string           `json:"description,omitempty"`
	Icon        string           `json:"icon,omitempty"`
	Element     string           `json:"element"`
	I18n        map[string]Texts `json:"i18n,omitempty"`
}

// DocActionDef is a button in the header of every document that opens one
// of the plugin's screens for it (/x/<project>/<screen>/<document slug>).
type DocActionDef struct {
	ID     string           `json:"id"`
	Label  string           `json:"label"`
	Icon   string           `json:"icon,omitempty"`
	Screen string           `json:"screen"`
	I18n   map[string]Texts `json:"i18n,omitempty"`
}
