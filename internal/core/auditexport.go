package core

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"io"
	"strconv"
	"strings"
	"time"

	"github.com/phoedox/phoedox/internal/store"
)

// Audit export (ADR-0093): admins filter the event log and download it as
// CSV or JSON. The export is an enterprise feature (audit_export): a
// license on self-hosted instances, plans in the cloud.

// maxAuditExport is the most entries one export holds.
const maxAuditExport = 100_000

// AuditScope is whose log: a project (owners), an organization (its
// admins) or, with both empty, the instance (system admins).
type AuditScope struct {
	Project string
	Org     string
}

// enterpriseAllowed tells whether an enterprise feature may be used: the
// instance license names it, or the operator sells it as a paid feature
// (PHOEDOX_PAID_FEATURES) and the subject is entitled (nil: the instance
// itself, allowed when the operator configured the feature).
func (s *Service) enterpriseAllowed(ctx context.Context, feature string, sub *Subject) bool {
	if s.Licensed(ctx, feature) {
		return true
	}
	if _, paid := s.PaidFeatures[feature]; !paid {
		return false
	}
	if sub == nil {
		return true
	}
	fa, err := s.Entitled(ctx, feature, *sub)
	return err == nil && fa.Allowed
}

// requireEnterprise returns validation.enterprise_feature when the feature
// is not available.
func (s *Service) requireEnterprise(ctx context.Context, feature string, sub *Subject) error {
	if s.enterpriseAllowed(ctx, feature, sub) {
		return nil
	}
	return invalid("validation.enterprise_feature", map[string]any{"feature": feature}, "%s needs a license or plan that includes it", feature)
}

// auditFilter checks the right to read a log and builds its filter; sub is
// who the export feature belongs to.
func (s *Service) auditFilter(ctx context.Context, a Actor, scope AuditScope, q AuditQuery) (store.EventFilter, *Subject, error) {
	if a.Via == "mcp" || a.Plugin != "" {
		return store.EventFilter{}, nil, ErrForbidden
	}
	f := store.EventFilter{Kind: q.Kind, Before: q.Before, Limit: q.Limit}
	var sub *Subject
	switch {
	case scope.Project != "":
		p, err := s.project(ctx, a, scope.Project, store.RoleOwner)
		if err != nil {
			return f, nil, err
		}
		f.ProjectID = p.ID
		ps, err := s.projectSubject(ctx, p)
		if err != nil {
			return f, nil, err
		}
		sub = &ps
	case scope.Org != "":
		if err := s.fullUser(a); err != nil {
			return f, nil, err
		}
		o, err := s.org(ctx, a, scope.Org, store.OrgAdmin)
		if err != nil {
			return f, nil, err
		}
		f.OrgID = o.ID
		os := orgSubject(o)
		sub = &os
	default:
		if !a.User.IsAdmin {
			return f, nil, ErrForbidden
		}
	}
	switch q.Via {
	case "web":
		f.Actor = "user:" + q.User
	case "mcp", "mcpapp", "token", "plugin":
		f.Actor = q.Via + ":" + q.User
	case "agent", "cli", "oauth":
		f.Actor = q.Via
	case "":
		if q.User != "" {
			f.Actor = "user:" + q.User
		}
	}
	if q.Days > 0 {
		f.Since = store.Time{Time: time.Now().AddDate(0, 0, -q.Days)}
	}
	if q.From != "" {
		d, err := time.Parse("2006-01-02", q.From)
		if err != nil {
			return f, nil, invalid("validation.audit_date", nil, "dates must be YYYY-MM-DD")
		}
		f.Since = store.Time{Time: d.UTC()}
	}
	if q.To != "" {
		d, err := time.Parse("2006-01-02", q.To)
		if err != nil {
			return f, nil, invalid("validation.audit_date", nil, "dates must be YYYY-MM-DD")
		}
		f.Until = store.Time{Time: d.UTC().AddDate(0, 0, 1)} // the whole last day
	}
	return f, sub, nil
}

// OrgAuditLog returns the log of an organization's projects (its admins).
func (s *Service) OrgAuditLog(ctx context.Context, a Actor, org string, q AuditQuery) ([]AuditEvent, error) {
	f, _, err := s.auditFilter(ctx, a, AuditScope{Org: org}, q)
	if err != nil {
		return nil, err
	}
	events, err := s.DB.Events(ctx, f)
	if err != nil {
		return nil, err
	}
	return s.describeEvents(ctx, events), nil
}

// AuditExportCheck checks rights, license and format before anything is
// written, so that the API can still answer with an error.
func (s *Service) AuditExportCheck(ctx context.Context, a Actor, scope AuditScope, q AuditQuery, format string) error {
	if format != "csv" && format != "json" {
		return invalid("validation.audit_format", nil, "format must be csv or json")
	}
	_, sub, err := s.auditFilter(ctx, a, scope, q)
	if err != nil {
		return err
	}
	return s.requireEnterprise(ctx, FeatureAuditExport, sub)
}

// csvCell keeps spreadsheets from reading a cell as a formula.
func csvCell(v string) string {
	if v != "" && strings.ContainsRune("=+-@\t\r", rune(v[0])) {
		return "'" + v
	}
	return v
}

// AuditExport writes the filtered log (newest first, at most 100,000
// entries) as CSV or JSON and records the export itself.
func (s *Service) AuditExport(ctx context.Context, a Actor, scope AuditScope, q AuditQuery, format string, w io.Writer) (int, error) {
	if err := s.AuditExportCheck(ctx, a, scope, q, format); err != nil {
		return 0, err
	}
	f, _, _ := s.auditFilter(ctx, a, scope, q)
	f.Limit, f.Before = 200, 0
	var cw *csv.Writer
	if format == "csv" {
		cw = csv.NewWriter(w)
		_ = cw.Write([]string{"id", "time", "via", "who", "actor", "detail", "provider", "kind", "subject", "project", "payload"})
	} else if _, err := io.WriteString(w, "["); err != nil {
		return 0, err
	}
	n := 0
	for n < maxAuditExport {
		page, err := s.DB.Events(ctx, f)
		if err != nil {
			return n, err
		}
		for _, e := range s.describeEvents(ctx, page) {
			if n >= maxAuditExport {
				break
			}
			if cw != nil {
				payload := string(e.Payload)
				if payload == "null" {
					payload = ""
				}
				_ = cw.Write([]string{strconv.FormatInt(e.ID, 10), e.CreatedAt.UTC().Format(time.RFC3339), e.Via, csvCell(e.Who), csvCell(e.Actor),
					csvCell(e.Detail), csvCell(e.Provider), csvCell(e.Kind), csvCell(e.Subject), e.ProjectID, csvCell(payload)})
			} else {
				b, err := json.Marshal(e)
				if err != nil {
					return n, err
				}
				sep := ","
				if n == 0 {
					sep = ""
				}
				if _, err := io.WriteString(w, sep+"\n"+string(b)); err != nil {
					return n, err
				}
			}
			n++
		}
		if len(page) < f.Limit {
			break
		}
		f.Before = page[len(page)-1].ID
	}
	if cw != nil {
		cw.Flush()
		if err := cw.Error(); err != nil {
			return n, err
		}
	} else if _, err := io.WriteString(w, "\n]\n"); err != nil {
		return n, err
	}
	projectID := ""
	if scope.Project != "" {
		if p, err := s.project(ctx, a, scope.Project, store.RoleOwner); err == nil {
			projectID = p.ID
		}
	}
	s.event(ctx, a, "audit.export", projectID, map[string]any{"format": format, "rows": n, "org": scope.Org, "kind": q.Kind, "via": q.Via, "from": q.From, "to": q.To, "days": q.Days})
	return n, nil
}
