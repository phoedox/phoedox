package core

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/phoedox/phoedox/internal/blob"
	"github.com/phoedox/phoedox/internal/plugins"
	"github.com/phoedox/phoedox/internal/plugins/plugintest"
	"github.com/phoedox/phoedox/internal/secret"
	"github.com/phoedox/phoedox/internal/store"
)

func pluginSetup(t *testing.T) (*Service, Actor, Actor, Actor, ed25519.PrivateKey) {
	t.Helper()
	s, owner, reader, stranger := setup(t)
	dir := t.TempDir()
	s.Blobs = blob.Local{Dir: filepath.Join(dir, "files")}
	s.TempDir = dir
	s.Box, _ = secret.New(make([]byte, 32))
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	rt := plugins.NewRuntime(slog.New(slog.NewTextHandler(io.Discard, nil)), 4)
	rt.Code = PluginErrorCode
	t.Cleanup(func() { rt.Close(context.Background()) })
	s.Plugins = PluginConfig{Runtime: rt, Keys: map[string]ed25519.PublicKey{"store-1": pub}, Version: "1.4.0"}
	return s, owner, reader, stranger, priv
}

func signed(t *testing.T, priv ed25519.PrivateKey, data []byte) *plugins.Signature {
	p, err := plugins.ReadPackage(data)
	if err != nil {
		t.Fatal(err)
	}
	sig := plugins.Sign(priv, "store-1", p.Manifest.ID, p.Manifest.Version, p.SHA256)
	return &sig
}

func TestPlugins(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, stranger, priv := pluginSetup(t)
	admin := owner
	admin.User.IsAdmin = true
	data := plugintest.Package(t, plugintest.Manifest)

	// Installing needs an admin and a trusted signature.
	if _, err := s.InstallPlugin(ctx, owner, data, signed(t, priv, data), "upload"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("non-admins must not install: %v", err)
	}
	if _, err := s.InstallPlugin(ctx, admin, data, nil, "upload"); invalidKey(err) != "validation.plugin_unsigned" {
		t.Fatalf("unsigned: %v", err)
	}
	_, other, _ := ed25519.GenerateKey(rand.Reader)
	bad := plugins.Sign(other, "store-1", "de.example.ups", "1.2.0", "x")
	if _, err := s.InstallPlugin(ctx, admin, data, &bad, "upload"); invalidKey(err) != "validation.plugin_signature" {
		t.Fatalf("bad signature: %v", err)
	}
	old := strings.Replace(plugintest.Manifest, ">=0.1.0 <2.0.0", ">=2.0.0", 1)
	oldData := plugintest.Package(t, old)
	if _, err := s.InstallPlugin(ctx, admin, oldData, signed(t, priv, oldData), "upload"); invalidKey(err) != "validation.plugin_incompatible" {
		t.Fatalf("incompatible: %v", err)
	}
	gen := s.PluginGeneration()
	info, err := s.InstallPlugin(ctx, admin, data, signed(t, priv, data), "upload")
	if err != nil || !info.Signed || info.Problem != "" || info.Version != "1.2.0" || !slices.Equal(info.Kinds, []string{"ups"}) {
		t.Fatalf("install: %v %+v", err, info)
	}
	if s.PluginGeneration() == gen {
		t.Fatal("installing must bump the generation")
	}

	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Haus", AIWriteMode: "direct"})
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)

	// Only owners enable plugins; readers see enabled ones only.
	if err := s.SetProjectPlugin(ctx, reader, p.Slug, "de.example.ups", true); !errors.Is(err, ErrForbidden) {
		t.Fatalf("readers must not enable: %v", err)
	}
	if list, _ := s.ProjectPlugins(ctx, reader, p.Slug); len(list) != 0 {
		t.Fatalf("not enabled yet: %+v", list)
	}
	if err := s.SetProjectPlugin(ctx, owner, p.Slug, "de.example.ups", true); err != nil {
		t.Fatal(err)
	}
	list, err := s.ProjectPlugins(ctx, reader, p.Slug)
	if err != nil || len(list) != 1 || !list[0].Enabled || list[0].Frontend != "/api/v1/plugins/de.example.ups/1.2.0/files/frontend/index.js" || list[0].Secrets != nil {
		t.Fatalf("reader view: %v %+v", err, list)
	}
	if _, err := s.PluginFile(ctx, reader, "de.example.ups", "1.2.0", "frontend/index.js"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.PluginFile(ctx, reader, "de.example.ups", "1.2.0", "backend.wasm"); !errors.Is(err, ErrNotFound) {
		t.Fatal("the backend is not served")
	}
	if list[0].Icon != "battery-charging" || list[0].Category != "servers" || list[0].Logo != "/api/v1/plugins/de.example.ups/1.2.0/files/logo.svg" || list[0].LogoDark != "" {
		t.Fatalf("tile and logo (ADR-0090): %+v", list[0])
	}

	// The plugin's kind is part of the data model and cannot be redefined.
	m, _ := s.DataModel(ctx, reader, p.Slug)
	k, ok := m.Find("ups")
	if !ok || k.Source != "plugin:de.example.ups" || k.Name != "USV" || k.Icon != "BatteryCharging" || len(k.Attrs) != 3 ||
		!k.Attrs[0].Required || k.Attrs[0].Unit != "VA" || k.Attrs[0].Label != "Kapazität" || k.Relations[0].Rel != "powers" {
		t.Fatalf("plugin kind: %+v", k)
	}
	if k.Names["en"] != "UPS" || k.Attrs[0].Labels["en"] != "Capacity" {
		t.Fatalf("translations from x-i18n: %+v %+v", k.Names, k.Attrs[0].Labels)
	}
	// Projects add own fields to the plugin's kind; its own fields stay.
	if _, err := s.DefineKind(ctx, owner, p.Slug, KindInput{ID: "ups", Attrs: []Attr{{Name: "kapazitaet", Type: "text"}}}); invalidKey(err) != "validation.attr_duplicate" {
		t.Fatalf("plugin field again: %v", err)
	}
	if _, err := s.DefineKind(ctx, owner, p.Slug, KindInput{ID: "ups", Name: "Meine USV", Attrs: []Attr{{Name: "standort", Label: "Standort", Type: "text"}}}); err != nil {
		t.Fatalf("extend plugin kind: %v", err)
	}
	m, _ = s.DataModel(ctx, reader, p.Slug)
	if k, _ = m.Find("ups"); k.Source != "plugin:de.example.ups" || k.Name != "USV" || len(k.Attrs) != 4 || !k.Attrs[3].Project || k.Attrs[3].Name != "standort" {
		t.Fatalf("extended plugin kind: %+v", k)
	}
	if err := s.DeleteKind(ctx, owner, p.Slug, "ups"); err != nil {
		t.Fatalf("remove the extension: %v", err)
	}
	if m, _ = s.DataModel(ctx, reader, p.Slug); len(m.Kinds[len(m.Kinds)-1].Attrs) != 3 {
		t.Fatalf("extension removed: %+v", m.Kinds[len(m.Kinds)-1])
	}

	// Settings: declared options with defaults, checked values (owners).
	list, _ = s.ProjectPlugins(ctx, owner, p.Slug)
	if len(list[0].Settings) != 3 || list[0].SettingValues["interval"] != float64(60) || list[0].SettingValues["mode"] != "quiet" || list[0].Settings[1].I18n["de"].Enum["quiet"] != "leise" {
		t.Fatalf("settings: %+v %+v", list[0].Settings, list[0].SettingValues)
	}
	for name, v := range map[string]any{"interval": float64(5), "mode": "shout", "notify": "yes", "other": true} {
		if _, err := s.SetPluginSettings(ctx, owner, p.Slug, "de.example.ups", map[string]any{name: v}); err == nil {
			t.Fatalf("setting %s=%v accepted", name, v)
		}
	}
	if _, err := s.SetPluginSettings(ctx, reader, p.Slug, "de.example.ups", map[string]any{"notify": true}); err == nil {
		t.Fatal("readers cannot change settings")
	}
	vals, err := s.SetPluginSettings(ctx, owner, p.Slug, "de.example.ups", map[string]any{"interval": float64(120), "notify": true})
	if err != nil || vals["interval"] != float64(120) || vals["notify"] != true || vals["mode"] != "quiet" {
		t.Fatalf("set settings: %v %+v", err, vals)
	}
	if vals, _ = s.SetPluginSettings(ctx, owner, p.Slug, "de.example.ups", map[string]any{"interval": nil}); vals["interval"] != float64(60) {
		t.Fatalf("reset to default: %+v", vals)
	}

	// Secrets: only declared names, never returned.
	if err := s.SetPluginSecrets(ctx, owner, p.Slug, "de.example.ups", map[string]string{"other": "x"}); invalidKey(err) != "validation.plugin_secret" {
		t.Fatalf("undeclared secret: %v", err)
	}
	if err := s.SetPluginSecrets(ctx, owner, p.Slug, "de.example.ups", map[string]string{"nut_password": "geheim"}); err != nil {
		t.Fatal(err)
	}
	if last, ok := s.schedLast[p.ID+"/de.example.ups"]; !ok || !last.IsZero() {
		t.Fatal("new settings: the plugin runs in the next scheduler round")
	}
	list, _ = s.ProjectPlugins(ctx, owner, p.Slug)
	if !list[0].Secrets["nut_password"] {
		t.Fatalf("secret flag: %+v", list[0])
	}
	ap, err := s.activePlugin(ctx, p.ID, "de.example.ups")
	if err != nil {
		t.Fatal(err)
	}
	if v, err := s.pluginEnv(owner, p, ap).Secret(ctx, "nut_password"); err != nil || v != "geheim" {
		t.Fatalf("secret: %q %v", v, err)
	}

	// Tools run with the caller's rights.
	out, err := s.PluginTool(ctx, reader, p.Slug, "de.example.ups", "ups.runtime", json.RawMessage(`{"ups":"keller"}`))
	if err != nil || !strings.Contains(string(out), `"keller"`) {
		t.Fatalf("tool: %s %v", out, err)
	}
	if _, err := s.PluginTool(ctx, stranger, p.Slug, "de.example.ups", "ups.runtime", nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("strangers: %v", err)
	}
	if _, err := s.PluginTool(ctx, reader, p.Slug, "de.example.ups", "nope", nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown tool: %v", err)
	}

	// Control tools: readers may not run them, AI clients only propose them.
	if _, err := s.PluginTool(ctx, reader, p.Slug, "de.example.ups", "ups.switch", json.RawMessage(`{"on":false}`)); !errors.Is(err, ErrForbidden) {
		t.Fatalf("reader must not switch: %v", err)
	}
	ai := Actor{User: owner.User, Via: "mcp"}
	out, err = s.PluginTool(ctx, ai, p.Slug, "de.example.ups", "ups.switch", json.RawMessage(`{"on":false}`))
	if err != nil || !strings.Contains(string(out), `"applied":false`) {
		t.Fatalf("AI switch must become a suggestion: %s %v", out, err)
	}
	sugs, _ := s.Suggestions(ctx, owner, p.Slug, "pending")
	if len(sugs) != 1 || sugs[0].Op != "plugin.call" {
		t.Fatalf("suggestion: %+v", sugs)
	}
	res, err := s.DecideSuggestion(ctx, owner, sugs[0].ID, true)
	if err != nil || !strings.Contains(fmt.Sprint(string(res.(json.RawMessage))), `"ups.switch"`) {
		t.Fatalf("accept runs the tool: %v %v", res, err)
	}
	if out, err := s.PluginTool(ctx, owner, p.Slug, "de.example.ups", "ups.switch", json.RawMessage(`{"on":true}`)); err != nil || !strings.Contains(string(out), `"on":true`) {
		t.Fatalf("owner switches directly: %s %v", out, err)
	}
	readerEnv := s.pluginEnv(Actor{User: reader.User, Via: "web", Plugin: "de.example.ups"}, p, ap)
	if _, err := readerEnv.GraphApply(ctx, plugins.Ops{Ops: []plugins.Op{{Op: "upsert", Kind: "ups", ID: "x"}}}, ap.pkg.Manifest.CanWriteKind, ap.pkg.Manifest.CanLink); !errors.Is(err, ErrForbidden) {
		t.Fatalf("a plugin must not write more than a reader: %v", err)
	}
	if tools := s.PluginTools(ctx); len(tools) != 2 || tools[0].Name != "ups.runtime" || len(tools[0].Input) == 0 || !strings.Contains(tools[1].Description, "confirm") {
		t.Fatalf("tools: %+v", tools)
	}

	// Schedules run as the user who enabled the plugin.
	now := time.Now()
	s.RunPluginSchedules(store.System(ctx), now)
	e, err := s.Entity(ctx, owner, p.Slug, "usv-keller")
	if err != nil || e.Entity.Source != "plugin" || !strings.Contains(string(e.Entity.Attrs), `"ladung":80`) {
		pps, _ := s.DB.ProjectPlugins(ctx, p.ID)
		t.Fatalf("scheduled run: %v %+v %+v %+v", err, e.Entity, pps, s.Plugins.Runtime.Logs(logKey(ctx, "de.example.ups")))
	}
	s.RunPluginSchedules(store.System(ctx), now.Add(10*time.Second))
	if v, _ := s.DB.PluginKV(ctx, p.ID, "de.example.ups", "count"); v != "1" {
		t.Fatalf("not due yet, count %s", v)
	}
	s.RunPluginSchedules(store.System(ctx), now.Add(61*time.Second))
	if v, _ := s.DB.PluginKV(ctx, p.ID, "de.example.ups", "count"); v != "2" {
		t.Fatalf("count %s", v)
	}
	// User changes reach plugins that subscribed (entity.*); its own changes do not.
	if _, err := s.UpsertEntity(ctx, owner, p.Slug, EntityInput{Kind: "device", Name: "NAS"}); err != nil {
		t.Fatal(err)
	}
	if v, _ := s.DB.PluginKV(ctx, p.ID, "de.example.ups", "count"); v != "3" {
		t.Fatalf("event count %s", v)
	}
	var actor string
	_ = s.DB.QueryRow(ctx, `SELECT actor FROM events WHERE subject = ? AND kind = 'entity.upsert' LIMIT 1`, e.Entity.ID).Scan(&actor)
	if actor != "plugin:"+owner.User.ID+":de.example.ups" {
		t.Fatalf("plugin writes need an actor: %q", actor)
	}
	pps, _ := s.DB.ProjectPlugins(ctx, p.ID)
	if pps[0].LastRun.IsZero() || pps[0].LastError != "" {
		t.Fatalf("last run: %+v", pps[0])
	}

	// Switched off or critically recalled plugins stop running.
	if _, err := s.SetPluginEnabled(ctx, admin, "de.example.ups", false); err != nil {
		t.Fatal(err)
	}
	if m, _ := s.DataModel(ctx, reader, p.Slug); slices.ContainsFunc(m.Kinds, func(k Kind) bool { return k.ID == "ups" }) {
		t.Fatal("kind of a disabled plugin")
	}
	if _, err := s.PluginTool(ctx, reader, p.Slug, "de.example.ups", "ups.runtime", nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("tool of a disabled plugin: %v", err)
	}
	_, _ = s.SetPluginEnabled(ctx, admin, "de.example.ups", true)
	row, _ := s.DB.GetPlugin(ctx, "de.example.ups")
	row.Recall = "critical"
	_ = s.DB.SavePlugin(ctx, row)
	if list, _ := s.ProjectPlugins(ctx, reader, p.Slug); len(list) != 0 {
		t.Fatal("recalled plugins are hidden from readers")
	}
	row.Recall = ""
	_ = s.DB.SavePlugin(ctx, row)

	// Uninstalling removes settings, data and the package.
	if err := s.UninstallPlugin(ctx, admin, "de.example.ups"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Blobs.Open(ctx, info.SHA256); !errors.Is(err, blob.ErrNotFound) {
		t.Fatal("package must be deleted")
	}
	if _, err := s.DB.PluginKV(ctx, p.ID, "de.example.ups", "count"); !errors.Is(err, store.ErrNotFound) {
		t.Fatal("plugin data must be deleted")
	}
	// Links: only with write rights for one end, or graph:link for any
	// entries; edges a plugin draws carry it as their source.
	for _, e := range []EntityInput{{Kind: "server", Slug: "nas", Name: "NAS"}, {Kind: "router", Slug: "fritz", Name: "Router"}} {
		if _, err := s.UpsertEntity(ctx, owner, p.Slug, e); err != nil {
			t.Fatal(err)
		}
	}
	ownerEnv := s.pluginEnv(Actor{User: owner.User, Via: "web", Plugin: "de.example.ups"}, p, ap)
	link := plugins.Ops{Ops: []plugins.Op{{Op: "link", From: "nas", Rel: "depends_on", To: "fritz"}}}
	if _, err := ownerEnv.GraphApply(ctx, link, ap.pkg.Manifest.CanWriteKind, ap.pkg.Manifest.CanLink); !errors.Is(err, plugins.ErrDenied) {
		t.Fatalf("links between other kinds need graph:link: %v", err)
	}
	withLink := ap.pkg.Manifest
	withLink.Permissions = append(slices.Clone(withLink.Permissions), "graph:link")
	if _, err := ownerEnv.GraphApply(ctx, link, withLink.CanWriteKind, withLink.CanLink); err != nil {
		t.Fatalf("graph:link: %v", err)
	}
	if d, _ := s.Entity(ctx, owner, p.Slug, "nas"); len(d.Edges) != 1 || d.Edges[0].Source != "plugin:de.example.ups" {
		t.Fatalf("edge source: %+v", d.Edges)
	}
	if withLink.CanWriteKind("server") {
		t.Fatal("graph:link does not change entries")
	}

	// Notices go to the entry's responsible person or the owners, once per key.
	n := plugins.Notice{Entity: "nas", Title: "Warranty of NAS ends", Body: "2026-12-24", Link: "e/nas", Key: "warranty:nas"}
	if r, err := ownerEnv.Notify(ctx, n); err != nil || fmt.Sprint(r) != "{1 false}" {
		t.Fatalf("notify: %v %v", err, r)
	}
	if r, _ := ownerEnv.Notify(ctx, n); fmt.Sprint(r) != "{0 true}" {
		t.Fatalf("once per key: %v", r)
	}
	if _, err := ownerEnv.Notify(ctx, plugins.Notice{Title: "x", Key: "k", Link: "../admin"}); err == nil {
		t.Fatal("links stay inside the project")
	}
	if nl, _ := s.Notifications(ctx, owner, false, 10); len(nl.Items) == 0 || nl.Items[0].Kind != "plugin.notice" || nl.Items[0].Link != "/p/"+p.Slug+"/e/nas" {
		t.Fatalf("notifications: %+v", nl)
	}
}

func TestPluginLicense(t *testing.T) {
	ctx := context.Background()
	s, owner, _, _, priv := pluginSetup(t)
	admin := owner
	admin.User.IsAdmin = true
	manifest := strings.Replace(plugintest.Manifest, `"description"`, `"license": {"paid": {"plan": "pro"}}, "description"`, 1)
	data := plugintest.Package(t, manifest)
	info, err := s.InstallPlugin(ctx, admin, data, signed(t, priv, data), "store")
	if err != nil || !info.License.Required || info.License.Valid {
		t.Fatalf("install: %v %+v", err, info.License)
	}
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Haus"})
	if err := s.SetProjectPlugin(ctx, owner, p.Slug, "de.example.ups", true); invalidKey(err) != "validation.plugin_license" {
		t.Fatalf("needs a license: %v", err)
	}
	inst, _ := s.InstanceID(ctx)
	sign := func(instance string) json.RawMessage {
		var f LicenseFile
		f.License.ID, f.License.PluginID, f.License.Plan, f.License.Kind = "l1", "de.example.ups", "pro", "purchase"
		f.License.OrgID, f.License.InstanceID, f.License.IssuedAt = store.TenantOf(ctx), instance, time.Now().UTC().Truncate(time.Second)
		msg, _ := json.Marshal(f.License)
		f.KeyID, f.Signature = "store-1", b64(ed25519.Sign(priv, msg))
		b, _ := json.Marshal(f)
		return b
	}
	if _, err := s.SetPluginLicense(ctx, admin, "de.example.ups", sign("other-instance")); invalidKey(err) != "validation.plugin_license_file" {
		t.Fatalf("license for another instance: %v", err)
	}
	info, err = s.SetPluginLicense(ctx, admin, "de.example.ups", sign(inst))
	if err != nil || !info.License.Valid || info.License.Plan != "pro" {
		t.Fatalf("license: %v %+v", err, info.License)
	}
	if err := s.SetProjectPlugin(ctx, owner, p.Slug, "de.example.ups", true); err != nil {
		t.Fatal(err)
	}
}

func b64(b []byte) string { return base64.StdEncoding.EncodeToString(b) }

type fakeStore struct {
	items   []CatalogEntry
	pkgs    map[string][]byte // id@version → package (themes, apps)
	priv    ed25519.PrivateKey
	catalog []CatalogEntry
	recalls map[string]Recall
	pkg     []byte
	sig     plugins.Signature
	channel string
}

func (f *fakeStore) Catalog(_ context.Context, _, _, channel string) ([]CatalogEntry, error) {
	f.channel = channel
	return f.catalog, nil
}
func (f *fakeStore) Collections(context.Context) ([]PluginCollection, error) {
	return []PluginCollection{{Slug: "home-lab", Title: "Home lab", Plugins: []string{"de.example.ups"}}}, nil
}
func (f *fakeStore) Items(_ context.Context, _, itemType, _ string) ([]CatalogEntry, error) {
	out := []CatalogEntry{}
	for _, e := range f.items {
		if e.Type == itemType {
			out = append(out, e)
		}
	}
	return out, nil
}
func (f *fakeStore) Versions(_ context.Context, id, _ string) ([]CatalogEntry, error) {
	out := []CatalogEntry{}
	for k := range f.pkgs {
		if i, v, _ := strings.Cut(k, "@"); i == id {
			out = append(out, CatalogEntry{ID: id, Version: v})
		}
	}
	return out, nil
}
func (f *fakeStore) Download(_ context.Context, id, version string) ([]byte, plugins.Signature, error) {
	if data, ok := f.pkgs[id+"@"+version]; ok {
		p, err := plugins.ReadPackage(data)
		if err != nil {
			return nil, plugins.Signature{}, err
		}
		return data, plugins.Sign(f.priv, "store-1", p.Manifest.ID, p.Manifest.Version, p.SHA256), nil
	}
	return f.pkg, f.sig, nil
}
func (f *fakeStore) Redeem(context.Context, string, string, string, string) (json.RawMessage, error) {
	return nil, errors.New("no")
}
func (f *fakeStore) Recalls(context.Context, map[string]string) (map[string]Recall, error) {
	return f.recalls, nil
}

func TestPluginStoreSync(t *testing.T) {
	ctx := context.Background()
	s, owner, _, _, priv := pluginSetup(t)
	admin := owner
	admin.User.IsAdmin = true
	data := plugintest.Package(t, plugintest.Manifest)
	fs := &fakeStore{pkg: data, sig: *signed(t, priv, data), catalog: []CatalogEntry{{ID: "de.example.ups", Version: "1.2.0"}}}
	s.Plugins.Store = fs
	if _, err := s.InstallFromStore(ctx, admin, "de.example.ups", "1.2.0"); err != nil {
		t.Fatal(err)
	}
	list, _ := s.PluginCatalog(ctx, admin)
	if list[0].Installed != "1.2.0" {
		t.Fatalf("catalog: %+v", list)
	}
	if fs.channel != "stable" {
		t.Fatalf("channel by default: %q", fs.channel)
	}
	yes := true
	if _, err := s.UpdateSettings(ctx, admin, SettingsPatch{PluginBeta: &yes}); err != nil {
		t.Fatal(err)
	}
	if _, _ = s.PluginCatalog(ctx, admin); fs.channel != "beta" {
		t.Fatalf("beta channel: %q", fs.channel)
	}
	if cols, err := s.PluginCollections(ctx, admin); err != nil || len(cols) != 1 || cols[0].Slug != "home-lab" {
		t.Fatalf("collections: %v %+v", err, cols)
	}
	if _, err := s.PluginCollections(ctx, owner); err == nil {
		t.Fatal("collections need an admin")
	}
	fs.catalog[0].Version = "1.3.0"
	fs.recalls = map[string]Recall{"de.example.ups": {Level: "critical", Note: "leak"}}
	if err := s.SyncPluginStore(ctx); err != nil {
		t.Fatal(err)
	}
	row, _ := s.DB.GetPlugin(ctx, "de.example.ups")
	if row.Latest != "1.3.0" || row.Recall != "critical" || row.RecallNote != "leak" {
		t.Fatalf("sync: %+v", row)
	}
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Haus"})
	if err := s.SetProjectPlugin(ctx, owner, p.Slug, "de.example.ups", true); invalidKey(err) != "validation.plugin_unusable" {
		t.Fatalf("recalled plugins cannot be enabled: %v", err)
	}
	fs.recalls = map[string]Recall{}
	_ = s.SyncPluginStore(ctx)
	if row, _ := s.DB.GetPlugin(ctx, "de.example.ups"); row.Recall != "" {
		t.Fatal("lifted recall")
	}
	// After the update the hint goes away: the list hides it at once, the
	// next sync clears it (Jan, 2026-11-29: the button stayed after Update).
	row, _ = s.DB.GetPlugin(ctx, "de.example.ups")
	row.Version = "1.3.0"
	if err := s.DB.SavePlugin(ctx, row); err != nil {
		t.Fatal(err)
	}
	if info := s.pluginInfo(ctx, row); info.Latest != "" {
		t.Fatalf("hint for the installed version: %q", info.Latest)
	}
	_ = s.SyncPluginStore(ctx)
	if row, _ := s.DB.GetPlugin(ctx, "de.example.ups"); row.Latest != "" {
		t.Fatalf("sync kept the installed version as newer: %q", row.Latest)
	}
}

// Plugin blocks (ADR-0086): listed per project, drawn by block_render with
// the SVG cleaned, checked by validate_blocks; core kinds cannot be taken over.
func TestPluginBlocks(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _, priv := pluginSetup(t)
	admin := owner
	admin.User.IsAdmin = true
	data := plugintest.Package(t, plugintest.Manifest)
	if _, err := s.InstallPlugin(ctx, admin, data, signed(t, priv, data), "upload"); err != nil {
		t.Fatal(err)
	}
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Haus"})
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)
	active := func(list []PluginBlockInfo) []PluginBlockInfo {
		return slices.DeleteFunc(list, func(b PluginBlockInfo) bool { return b.Missing != nil })
	}
	if list, _ := s.PluginBlocks(ctx, reader, p.Slug); len(active(list)) != 0 {
		t.Fatalf("not enabled yet: %+v", list)
	}
	if _, err := s.RenderPluginBlock(ctx, reader, p.Slug, "timeline", "x", "de", 0); !errors.Is(err, ErrNotFound) {
		t.Fatalf("disabled plugin must not draw: %v", err)
	}
	if err := s.SetProjectPlugin(ctx, owner, p.Slug, "de.example.ups", true); err != nil {
		t.Fatal(err)
	}
	list, err := s.PluginBlocks(ctx, reader, p.Slug)
	list = active(list)
	if err != nil || len(list) != 1 || list[0].Kind != "timeline" || list[0].Element != "phx-timeline" || !list[0].Board || !list[0].Live || list[0].Size == nil || list[0].Size.W != 500 ||
		list[0].Frontend != "/api/v1/plugins/de.example.ups/1.2.0/files/frontend/index.js" {
		t.Fatalf("blocks: %v %+v", err, list)
	}
	r, err := s.RenderPluginBlock(ctx, reader, p.Slug, "timeline", "2026-01-01", "de", 600)
	if err != nil || !strings.Contains(r.SVG, "timeline:de") || strings.Contains(r.SVG, "script") || strings.Contains(r.SVG, "onclick") || len(r.Problems) != 0 {
		t.Fatalf("render: %v %+v", err, r)
	}
	if _, err := s.RenderPluginBlock(ctx, reader, p.Slug, "chart", "{}", "de", 600); !errors.Is(err, ErrNotFound) {
		t.Fatalf("core kinds stay with the core: %v", err)
	}
	md := "```timeline\nbad\n```\n\nText\n\n```timeline\n2026-01-01\n```"
	ps, err := s.ValidateBlocks(ctx, reader, p.Slug, "", &md)
	if err != nil || len(ps) != 1 || ps[0].Kind != "timeline" || ps[0].Block != 1 || ps[0].Line != 2 || ps[0].Message != "bad is not a date" {
		t.Fatalf("validate: %v %+v", err, ps)
	}
	for _, bad := range []string{
		strings.Replace(plugintest.Manifest, `"element": "phx-timeline", `, ``, 1), // live without an element
		strings.Replace(plugintest.Manifest, `"w": 500`, `"w": 5000`, 1),           // too wide
		strings.Replace(plugintest.Manifest, `"board": true, "live"`, `"live"`, 1), // live without board
	} {
		if _, err := plugins.ParseManifest([]byte(bad)); err == nil {
			t.Errorf("accepted: %s", bad[strings.Index(bad, `"blocks"`):][:160])
		}
	}
	pub := s.PubPluginBlock(ctx, p, nil, "timeline", "x", "en", func(string) string { return "" })
	if !strings.Contains(pub, "timeline:en") {
		t.Fatalf("published: %q", pub)
	}

	// Pictures may read the graph and the settings; they are drawn again
	// when the graph changes, and know when they are for the public.
	drawn := func(public bool) string {
		t.Helper()
		if public {
			return html.UnescapeString(s.PubPluginBlock(ctx, p, nil, "timeline", "graph", "en", func(string) string { return "" }))
		}
		r, err := s.RenderPluginBlock(ctx, reader, p.Slug, "timeline", "graph", "en", 600)
		if err != nil {
			t.Fatal(err)
		}
		return html.UnescapeString(r.SVG)
	}
	if g := drawn(false); !strings.Contains(g, `"entities":0`) || !strings.Contains(g, `"mode":"quiet"`) || !strings.Contains(g, `"public":false`) {
		t.Fatalf("graph picture: %s", g)
	}
	for _, slug := range []string{"usv-keller", "usv-buero"} {
		if _, err := s.UpsertEntity(ctx, owner, p.Slug, EntityInput{Kind: "ups", Slug: slug, Name: slug, Attrs: map[string]any{"kapazitaet": 900}}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Link(ctx, owner, p.Slug, EdgeInput{From: "usv-keller", Rel: "powers", To: "usv-buero"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetPluginSettings(ctx, owner, p.Slug, "de.example.ups", map[string]any{"mode": "loud"}); err != nil {
		t.Fatal(err)
	}
	if g := drawn(false); !strings.Contains(g, `"entities":2`) || !strings.Contains(g, `"edges":1`) || !strings.Contains(g, `"mode":"loud"`) ||
		!strings.Contains(g, `"status":["usv-keller=unknown","nope=unknown"]`) {
		t.Fatalf("graph picture after changes: %s", g)
	}
	if g := drawn(true); !strings.Contains(g, `"public":true`) || !strings.Contains(g, `"entities":2`) {
		t.Fatalf("public picture: %s", g)
	}
}

func TestLicenseTerms(t *testing.T) {
	free := parseLicenseTerms(json.RawMessage(`{"noncommercial": "free", "commercial": "free"}`))
	if free.Paid != nil || free.Commercial != nil {
		t.Fatalf("free: %+v", free)
	}
	paid := parseLicenseTerms(json.RawMessage(`{"noncommercial": "free", "commercial": {"plan": "org", "trialDays": 14}, "paid": {"plan": "pro"}}`))
	if paid.Commercial == nil || paid.Commercial.TrialDays != 14 || paid.Paid == nil || paid.Paid.Plan != "pro" {
		t.Fatalf("paid: %+v", paid)
	}
	if none := parseLicenseTerms(nil); none.Paid != nil || none.Commercial != nil {
		t.Fatal("no license")
	}
}

// Plugin document types (ADR-0087): documents of a type a plugin adds keep
// JSON content that the plugin's doc_validate checks; the type exists only
// while the plugin is active; plugins write documents with docs.save.
func TestPluginDocTypes(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _, priv := pluginSetup(t)
	admin := owner
	admin.User.IsAdmin = true
	m := strings.Replace(plugintest.Manifest, `"settings": "schemas/settings.json"`,
		`"settings": "schemas/settings.json", "documentTypes": [{ "id": "checklist", "label": "Checklist", "icon": "list-checks", "element": "phx-checklist", "i18n": {"de": {"label": "Checkliste"}} }, { "id": "board", "label": "Not mine", "element": "phx-x" }]`, 1)
	m = strings.Replace(m, `{ "name": "ups.runtime"`, `{ "name": "ups.page", "description": "Writes a page." }, { "name": "ups.text" }, { "name": "ups.ai" }, { "name": "ups.runtime"`, 1)
	m = strings.Replace(m, `"graph:read",`, `"graph:read", "docs:read", "docs:write:checklist,markdown",`, 1)
	for _, bad := range []string{
		strings.Replace(m, `"element": "phx-checklist"`, `"element": "checklist"`, 1),                          // not phx-<name>
		strings.Replace(m, `"frontend": { "module": "frontend/index.js" },`, ``, 1),                            // no frontend
		strings.Replace(m, `{ "id": "board", "label": "Not mine"`, `{ "id": "checklist", "label": "Twice"`, 1), // twice
	} {
		if _, err := plugins.ParseManifest([]byte(bad)); err == nil {
			t.Errorf("accepted: %s", bad[strings.Index(bad, `"documentTypes"`):][:120])
		}
	}
	data := plugintest.Package(t, m)
	if _, err := s.InstallPlugin(ctx, admin, data, signed(t, priv, data), "upload"); err != nil {
		t.Fatal(err)
	}
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Haus"})
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)
	in := DocumentInput{Type: "checklist", Title: "Packen", Content: json.RawMessage(`{"items":[" Zelt ","Kocher"]}`)}
	if _, err := s.CreateDocument(ctx, owner, p.Slug, in); invalidKey(err) != "validation.doc_type_plugin" {
		t.Fatalf("type without the plugin: %v", err)
	}
	if err := s.SetProjectPlugin(ctx, owner, p.Slug, "de.example.ups", true); err != nil {
		t.Fatal(err)
	}
	types, err := s.PluginDocTypes(ctx, reader, p.Slug)
	if err != nil || len(types) != 1 || types[0].Type != "checklist" || types[0].Element != "phx-checklist" || types[0].I18n["de"].Label != "Checkliste" {
		t.Fatalf("types (core types stay with the core): %v %+v", err, types)
	}
	res, err := s.CreateDocument(ctx, owner, p.Slug, in)
	if err != nil || res.Document == nil || string(res.Document.Content) != `{"items":["Zelt","Kocher"]}` {
		t.Fatalf("create: %v %+v", err, res)
	}
	slug := res.Document.Slug
	if hits, _ := s.Search(ctx, reader, "Kocher", p.Slug, 10); len(hits) == 0 {
		t.Fatal("the texts of plugin documents are searchable")
	}
	bad := json.RawMessage(`{"items":["ok","bad"]}`)
	if _, err := s.UpdateDocument(ctx, owner, p.Slug, slug, DocumentPatch{Content: bad}); invalidKey(err) != "validation.plugin_doc" {
		t.Fatalf("doc_validate refuses: %v", err)
	}
	if _, err := s.UpdateDocument(ctx, owner, p.Slug, slug, DocumentPatch{Content: json.RawMessage(`[1]`)}); invalidKey(err) != "validation.doc_content" {
		t.Fatalf("content must be an object: %v", err)
	}
	if _, err := s.UpdateDocument(ctx, reader, p.Slug, slug, DocumentPatch{Content: json.RawMessage(`{"items":[]}`)}); err == nil {
		t.Fatal("readers do not write")
	}
	title := "Packliste"
	if r, err := s.UpdateDocument(ctx, owner, p.Slug, slug, DocumentPatch{Title: &title}); err != nil || string(r.Document.Content) != `{"items":["Zelt","Kocher"]}` {
		t.Fatalf("title only keeps the content: %v", err)
	}

	// The plugin writes documents of the types it may write, as the caller.
	call := func(args string) (map[string]any, error) {
		raw, err := s.PluginTool(ctx, owner, p.Slug, "de.example.ups", "ups.page", json.RawMessage(args))
		var out map[string]any
		_ = json.Unmarshal(raw, &out)
		return out, err
	}
	out, err := call(`{"type":"markdown","title":"Vom Plugin","markdown":"Hallo @nobody"}`)
	if err != nil || out["ok"] != true {
		t.Fatalf("docs.save markdown: %v %v", err, out)
	}
	if d, err := s.Document(ctx, owner, p.Slug, "vom-plugin"); err != nil || d.Type != store.DocMarkdown {
		t.Fatalf("created page: %v", err)
	}
	if out, _ := call(`{"type":"whiteboard","title":"Nein"}`); out["ok"] == true || !strings.Contains(fmt.Sprint(out["error"]), "docs:write") {
		t.Fatalf("whiteboard is not allowed: %v", out)
	}
	if out, _ := call(`{"ref":"` + slug + `","content":{"items":["Schlafsack"]}}`); out["ok"] != true {
		t.Fatalf("docs.save update: %v", out)
	}
	if d, _ := s.Document(ctx, owner, p.Slug, slug); string(d.Content) != `{"items":["Schlafsack"]}` {
		t.Fatalf("updated: %s", d.Content)
	}

	// Plugins read uploaded documents and ask the AI only with ai:use.
	callTool := func(tool, args string) map[string]any {
		raw, _ := s.PluginTool(ctx, owner, p.Slug, "de.example.ups", tool, json.RawMessage(args))
		var out map[string]any
		_ = json.Unmarshal(raw, &out)
		return out
	}
	text := base64.StdEncoding.EncodeToString([]byte("§ 1 Scope\nThe operator must log."))
	if out := callTool("ups.text", `{"data":"`+text+`","filename":"vo.txt"}`); out["ok"] != true || !strings.Contains(fmt.Sprint(out["result"]), "operator must log") {
		t.Fatalf("text.extract: %v", out)
	}
	if out := callTool("ups.text", `{"data":"AAEC","filename":"x.bin"}`); out["ok"] == true {
		t.Fatalf("binary garbage: %v", out)
	}
	if out := callTool("ups.ai", `{"prompt":"hi"}`); out["ok"] == true || !strings.Contains(fmt.Sprint(out["error"]), "ai:use") {
		t.Fatalf("ai without permission: %v", out)
	}

	// doc_saved keeps the graph in step, as the person who saved.
	if e, err := s.Entity(ctx, reader, p.Slug, "cl-"+slug); err != nil || e.Entity.Name != "Packliste" || !strings.Contains(string(e.Entity.Attrs), `"kapazitaet":1`) {
		t.Fatalf("doc_saved: %v %+v", err, e)
	}

	// doc_render draws the document; inside the project it reads documents of
	// its own types only, in public not even those.
	svg, err := s.RenderPluginDoc(ctx, reader, p.Slug, slug, slug, "de", 400)
	if err != nil || !strings.Contains(svg, "Packliste|1|list=true|md=false|get=read|public=false|de") || strings.Contains(svg, "<script") {
		t.Fatalf("render: %v %s", err, svg)
	}
	if svg, _ := s.RenderPluginDoc(ctx, reader, p.Slug, slug, "vom-plugin", "", 0); !strings.Contains(svg, "get=denied") || !strings.Contains(svg, "|en") {
		t.Fatalf("render reads a markdown page: %s", svg)
	}
	d, _ := s.Document(ctx, owner, p.Slug, slug)
	if svg := s.PublicPluginDoc(ctx, p, d, nil, slug, "en", nil); !strings.Contains(svg, "list=false|md=false|get=denied|public=true") {
		t.Fatalf("public render: %s", svg)
	}
	if svg := s.PublicPluginDoc(ctx, p, d, []store.Document{d}, slug, "en", nil); !strings.Contains(svg, "list=true|md=false|get=read|public=true") {
		t.Fatalf("public render reads the published documents of its types: %s", svg)
	}
	if _, err := s.RenderPluginDoc(ctx, Actor{}, p.Slug, slug, "", "", 0); err == nil {
		t.Fatal("strangers do not render")
	}

	// Plugin documents are edited in drafts like floor plans: the plugin
	// checks the draft's content, publishing makes it the document.
	if _, err := s.StartDraft(ctx, owner, p.Slug, slug); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SaveDraft(ctx, owner, p.Slug, slug, DraftPatch{Content: json.RawMessage(`{"items":["bad"]}`)}); invalidKey(err) != "validation.plugin_doc" {
		t.Fatalf("draft content is checked: %v", err)
	}
	if di, err := s.SaveDraft(ctx, owner, p.Slug, slug, DraftPatch{Content: json.RawMessage(`{"items":[" Isomatte ","Zelt"]}`)}); err != nil || di.Markdown != `{"items":["Isomatte","Zelt"]}` {
		t.Fatalf("draft: %v %+v", err, di)
	}
	if d, _ := s.Document(ctx, owner, p.Slug, slug); string(d.Content) != `{"items":["Schlafsack"]}` {
		t.Fatalf("the published content stays: %s", d.Content)
	}
	if r, err := s.UpdateDocument(ctx, owner, p.Slug, slug, DocumentPatch{Content: json.RawMessage(`{"items":["Zelt","Kocher","Topf"]}`)}); err != nil || r.Draft == nil {
		t.Fatalf("changes go into the open draft: %v %+v", err, r)
	}
	if _, err := s.PublishDraft(ctx, owner, p.Slug, slug); err != nil {
		t.Fatal(err)
	}
	if d, _ := s.Document(ctx, owner, p.Slug, slug); string(d.Content) != `{"items":["Zelt","Kocher","Topf"]}` {
		t.Fatalf("published draft: %s", d.Content)
	}
	if e, _ := s.Entity(ctx, reader, p.Slug, "cl-"+slug); !strings.Contains(string(e.Entity.Attrs), `"kapazitaet":3`) {
		t.Fatalf("doc_saved after publishing: %s", e.Entity.Attrs)
	}
	if d, _ := s.Document(ctx, owner, p.Slug, slug); d.Version > 1 {
		if _, err := s.RestoreVersion(ctx, owner, p.Slug, slug, d.Version-1); err != nil {
			t.Fatalf("restore: %v", err)
		}
		if d2, _ := s.Document(ctx, owner, p.Slug, slug); string(d2.Content) != `{"items":["Schlafsack"]}` {
			t.Fatalf("restored: %s", d2.Content)
		}
	}
	if st1, _ := s.DB.DocTypesStamp(ctx, p.ID, []string{"checklist"}); st1 == "" || st1 == "0/0" {
		t.Fatalf("stamp: %q", st1)
	}

	// A type that moved into the plugin (ADR-0087) needs it where it is used.
	if _, err := s.MovedDocType(ctx, reader, p.Slug, "checklist"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("not moved: %v", err)
	}
	movedDocTypes["checklist"] = MovedBlock{Plugin: "de.example.ups", Label: "Checklist"}
	t.Cleanup(func() { delete(movedDocTypes, "checklist") })
	if _, err := s.MovedDocType(ctx, reader, p.Slug, "checklist"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("plugin active: %v", err)
	}
	if uses, err := s.DB.ProjectsWithDocTypes(ctx, []string{"checklist", "nope"}); err != nil || len(uses) != 1 || uses[0].ProjectID != p.ID {
		t.Fatalf("projects with doc types: %v %+v", err, uses)
	}

	// Without the plugin the documents stay but cannot be changed.
	if err := s.SetProjectPlugin(ctx, owner, p.Slug, "de.example.ups", false); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Document(ctx, reader, p.Slug, slug); err != nil {
		t.Fatalf("still readable: %v", err)
	}
	if _, err := s.UpdateDocument(ctx, owner, p.Slug, slug, DocumentPatch{Content: json.RawMessage(`{"items":[]}`)}); invalidKey(err) != "validation.doc_type_plugin" {
		t.Fatalf("changes need the plugin: %v", err)
	}
	if mp, err := s.MovedDocType(ctx, reader, p.Slug, "checklist"); err != nil || mp == nil || mp.Plugin != "de.example.ups" || !mp.Installed {
		t.Fatalf("moved type without the plugin: %v %+v", err, mp)
	}
	if err := s.InstallMovedBlockPlugins(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := s.MovedDocType(ctx, reader, p.Slug, "checklist"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("the job enables the plugin where its documents are: %v", err)
	}
}

// Plugin relations may start at kinds the plugin does not own ("*" or other
// kinds), e.g. anything satisfies a requirement.
func TestPluginCrossRelations(t *testing.T) {
	ctx := context.Background()
	s, owner, _, _, priv := pluginSetup(t)
	admin := owner
	admin.User.IsAdmin = true
	m := strings.Replace(plugintest.Manifest, `{ "id": "powers", "from": ["ups"], "to": ["*"] }`,
		`{ "id": "powers", "from": ["ups"], "to": ["*"] }, { "id": "backed_by", "from": ["*"], "to": ["ups"] }, { "id": "fed_by", "from": ["server"], "to": ["ups"] }`, 1)
	data := plugintest.Package(t, m)
	if _, err := s.InstallPlugin(ctx, admin, data, signed(t, priv, data), "upload"); err != nil {
		t.Fatal(err)
	}
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Haus"})
	for _, e := range []EntityInput{{Kind: "server", Slug: "nas", Name: "NAS"}, {Kind: "router", Slug: "fritz", Name: "Router"}} {
		if _, err := s.UpsertEntity(ctx, owner, p.Slug, e); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.SetProjectPlugin(ctx, owner, p.Slug, "de.example.ups", true); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpsertEntity(ctx, owner, p.Slug, EntityInput{Kind: "ups", Slug: "usv", Name: "USV", Attrs: map[string]any{"kapazitaet": 900}}); err != nil {
		t.Fatal(err)
	}
	for _, in := range []EdgeInput{{From: "nas", Rel: "backed_by", To: "usv"}, {From: "fritz", Rel: "backed_by", To: "usv"}, {From: "nas", Rel: "fed_by", To: "usv"}} {
		if _, err := s.Link(ctx, owner, p.Slug, in); err != nil {
			t.Fatalf("%+v: %v", in, err)
		}
	}
	if _, err := s.Link(ctx, owner, p.Slug, EdgeInput{From: "fritz", Rel: "fed_by", To: "usv"}); invalidKey(err) != "validation.rel_not_allowed" {
		t.Fatalf("fed_by only from servers: %v", err)
	}
}

// Plugins add project tabs, full-screen views and document actions
// (ADR-0087); tabs and views that left the core show what is missing and
// projects that used them get the plugin (ADR-0088).
func TestPluginTabsAndScreens(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _, priv := pluginSetup(t)
	admin := owner
	admin.User.IsAdmin = true
	m := strings.Replace(plugintest.Manifest, `"settings": "schemas/settings.json"`, `"settings": "schemas/settings.json",
		"tabs": [{ "id": "house", "label": "Household", "icon": "house", "element": "phx-house", "i18n": {"de": {"label": "Haushalt"}} }],
		"screens": [{ "id": "wall", "label": "Wall display", "element": "phx-wall" }],
		"documentActions": [{ "id": "show-wall", "label": "Wall display", "icon": "monitor-play", "screen": "wall" }]`, 1)
	for _, bad := range []string{
		strings.Replace(m, `"screen": "wall"`, `"screen": "nope"`, 1),
		strings.Replace(m, `"element": "phx-house"`, `"element": "house"`, 1),
	} {
		if _, err := plugins.ParseManifest([]byte(bad)); err == nil {
			t.Error("accepted a bad tab, screen or action")
		}
	}
	data := plugintest.Package(t, m)
	if _, err := s.InstallPlugin(ctx, admin, data, signed(t, priv, data), "upload"); err != nil {
		t.Fatal(err)
	}
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Haus"})
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)

	movedUI["tab:house"] = MovedBlock{Plugin: "de.example.ups", Label: "Household"}
	movedFeatures["house"] = MovedBlock{Plugin: "de.example.ups", Label: "Household"}
	movedSettings["de.example.ups"] = func(*Service, context.Context, string) map[string]any { return map[string]any{"notify": false} }
	t.Cleanup(func() {
		delete(movedUI, "tab:house")
		delete(movedFeatures, "house")
		delete(movedSettings, "de.example.ups")
	})
	if mp, err := s.MovedUI(ctx, reader, p.Slug, "tab:house"); err != nil || mp == nil || !mp.Installed || mp.Plugin != "de.example.ups" {
		t.Fatalf("moved tab: %v %+v", err, mp)
	}
	if _, err := s.MovedUI(ctx, reader, p.Slug, "screen:nope"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("not moved: %v", err)
	}
	// The project had the tab switched on: the job enables the plugin there.
	p.Features = append(p.Features, "house")
	if err := s.DB.UpdateProject(ctx, p); err != nil {
		t.Fatal(err)
	}
	if err := s.InstallMovedBlockPlugins(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := s.MovedUI(ctx, reader, p.Slug, "tab:house"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("enabled for the project that had the tab: %v", err)
	}
	if pps, _ := s.DB.ProjectPlugins(ctx, p.ID); len(pps) != 1 || pps[0].Settings != `{"notify":false}` {
		t.Fatalf("settings the core kept are taken over: %+v", pps)
	}
	list, err := s.ProjectPlugins(ctx, reader, p.Slug)
	if err != nil || len(list) != 1 || len(list[0].Tabs) != 1 || list[0].Tabs[0].I18n["de"].Label != "Haushalt" ||
		len(list[0].Screens) != 1 || len(list[0].DocumentActions) != 1 || list[0].DocumentActions[0].Screen != "wall" {
		t.Fatalf("plugin ui: %v %+v", err, list)
	}
}
