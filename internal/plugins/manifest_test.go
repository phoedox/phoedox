package plugins

import (
	"fmt"
	"testing"
)

func TestManifestItemTypes(t *testing.T) {
	theme := `{"type":"theme","id":"de.example.forest","name":"Forest","version":"1.0.0","engines":{"phoedox":">=1.0.0"}}`
	m, err := ParseManifest([]byte(theme))
	if err != nil || m.Kind() != TypeTheme {
		t.Fatalf("theme without hostApi: %v", err)
	}
	if err := m.Supported("1.4.0"); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{
		`{"type":"widget","id":"de.example.x","name":"X","version":"1.0.0","engines":{"phoedox":">=1.0.0"}}`,
		`{"type":"app","id":"de.example.x","name":"X","version":"1.0.0","engines":{"phoedox":">=1.0.0"},"permissions":["graph:read"]}`,
		`{"id":"de.example.x","name":"X","version":"1.0.0","engines":{"phoedox":">=1.0.0"}}`,
	} {
		if _, err := ParseManifest([]byte(bad)); err == nil {
			t.Fatalf("must fail: %s", bad)
		}
	}
}

func TestManifestPagesAndImporters(t *testing.T) {
	base := `{"id":"com.phoedox.genealogy","name":"Family tree","version":"1.0.0","hostApi":"1","engines":{"phoedox":">=1.0.0"},"contributes":{"mcpTools":[{"name":"genealogy.import_json"}],%s}}`
	ok := fmt.Sprintf(base, `"pages":[{"id":"family-tree","label":"Family tree","template":"`+"```familytree\\n@{{entity:relative}}\\n```"+`","i18n":{"de":{"label":"Stammbaum"}}}],
		"importers":[{"id":"json","label":"JSON","accept":[".json"],"tool":"genealogy.import_json"}]`)
	m, err := ParseManifest([]byte(ok))
	if err != nil || len(m.Contributes.Pages) != 1 || len(m.Contributes.Importers) != 1 {
		t.Fatalf("ok manifest: %v", err)
	}
	if k := EntityPlaceholder.FindStringSubmatch(m.Contributes.Pages[0].Template); len(k) != 2 || k[1] != "relative" {
		t.Fatalf("placeholder: %v", k)
	}
	for name, c := range map[string]string{
		"empty template":  `"pages":[{"id":"tree","label":"Tree","template":""}]`,
		"bad entity kind": `"pages":[{"id":"tree","label":"Tree","template":"{{entity:A B}}"}]`,
		"unknown tool":    `"importers":[{"id":"json","label":"JSON","tool":"nope"}]`,
		"bad ending":      `"importers":[{"id":"json","label":"JSON","accept":["json"],"tool":"genealogy.import_json"}]`,
	} {
		if _, err := ParseManifest([]byte(fmt.Sprintf(base, c))); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
