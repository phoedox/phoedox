package core

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/phoedox/phoedox/internal/store"
)

func TestAuditExport(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _ := setup(t)
	admin := Actor{User: store.User{ID: "sys", Name: "Sys", IsAdmin: true}, Via: "web"}
	o, err := s.CreateOrg(ctx, admin, OrgInput{Name: "Acme", AdminEmail: "owner@x.de"})
	if err != nil {
		t.Fatal(err)
	}
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Werk", Org: &o.Slug})
	other, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Privat"})
	if _, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocMarkdown, Title: "=SUM(A1)", Markdown: "x"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateDocument(ctx, owner, other.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Elsewhere", Markdown: "x"}); err != nil {
		t.Fatal(err)
	}

	// The organization's log holds its projects only; org admins read it, members not.
	evs, err := s.OrgAuditLog(ctx, owner, o.Slug, AuditQuery{Kind: "document."})
	if err != nil || len(evs) != 1 || evs[0].ProjectID != p.ID {
		t.Fatalf("org log: %v %+v", err, evs)
	}
	if _, err := s.OrgAuditLog(ctx, reader, o.Slug, AuditQuery{}); err == nil {
		t.Fatal("non-members must not read the org log")
	}
	// Dates: from/to are whole days (UTC).
	today := time.Now().UTC().Format("2006-01-02")
	if evs, _ := s.AuditLog(ctx, owner, p.Slug, AuditQuery{From: today, To: today}); len(evs) == 0 {
		t.Fatal("today's entries missing")
	}
	if evs, _ := s.AuditLog(ctx, owner, p.Slug, AuditQuery{To: "2001-01-01"}); len(evs) != 0 {
		t.Fatalf("old range: %+v", evs)
	}
	if _, err := s.AuditLog(ctx, owner, p.Slug, AuditQuery{From: "gestern"}); invalidKey(err) != "validation.audit_date" {
		t.Fatalf("bad date: %v", err)
	}

	// Without a license or plan the export is refused.
	var buf bytes.Buffer
	if _, err := s.AuditExport(ctx, owner, AuditScope{Project: p.Slug}, AuditQuery{}, "csv", &buf); invalidKey(err) != "validation.enterprise_feature" || buf.Len() != 0 {
		t.Fatalf("no license: %v %q", err, buf.String())
	}
	if err := s.AuditExportCheck(ctx, owner, AuditScope{}, AuditQuery{}, "csv"); err != ErrForbidden {
		t.Fatalf("instance export is for system admins: %v", err)
	}
	// In the cloud the operator sells it; accounts from before the date have it.
	s.PaidFeatures = map[string]time.Time{FeatureAuditExport: time.Now().Add(24 * time.Hour)}
	if err := s.AuditExportCheck(ctx, owner, AuditScope{Project: p.Slug}, AuditQuery{}, "xml"); invalidKey(err) != "validation.audit_format" {
		t.Fatalf("format: %v", err)
	}
	n, err := s.AuditExport(ctx, owner, AuditScope{Project: p.Slug}, AuditQuery{Kind: "document."}, "csv", &buf)
	if err != nil || n != 1 {
		t.Fatalf("csv: %v %d", err, n)
	}
	rows, err := csv.NewReader(&buf).ReadAll()
	if err != nil || len(rows) != 2 || rows[0][0] != "id" || rows[1][7] != "document.create" {
		t.Fatalf("csv rows: %v %v", err, rows)
	}
	// Formulas are defused in spreadsheets.
	if csvCell("=1+1") != "'=1+1" || csvCell("@x") != "'@x" || csvCell("ok") != "ok" {
		t.Fatal("csvCell")
	}
	buf.Reset()
	if n, err := s.AuditExport(ctx, admin, AuditScope{Org: o.Slug}, AuditQuery{}, "json", &buf); err != nil || n == 0 {
		t.Fatalf("org json: %v %d", err, n)
	}
	var list []AuditEvent
	if err := json.Unmarshal(buf.Bytes(), &list); err != nil || len(list) == 0 {
		t.Fatalf("json: %v %s", err, buf.String())
	}
	for _, e := range list {
		if e.ProjectID != p.ID {
			t.Fatalf("other project in the org export: %+v", e)
		}
	}
	// The export itself is logged.
	if evs, _ := s.AuditLog(ctx, owner, p.Slug, AuditQuery{Kind: "audit.export"}); len(evs) != 1 {
		t.Fatalf("export not logged: %+v", evs)
	}
}
