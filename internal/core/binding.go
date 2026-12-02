package core

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/phoedox/phoedox/internal/store"
	"github.com/phoedox/phoedox/resources"
)

// Binding AI instructions (ADR-0094): pages that people mark as binding are
// given to every AI that works on a project – AI clients (get_project,
// get_instructions), Phoedox's AI chat, and coding agents through AGENTS.md
// in hand-offs. A page binds its own project, or (marked by organization
// admins) every project of its organization. They are a prompt; hard limits
// come from checks in the repository (CI, required reviewers, protected
// branches).

// Binding scopes.
const (
	BindingProject = "project"
	BindingOrg     = "organization"
)

// BindingPage is one binding page as AI clients see it.
type BindingPage struct {
	Ref     string `json:"ref"` // project/slug
	Title   string `json:"title"`
	Scope   string `json:"scope"`
	Version int    `json:"version"`
	URL     string `json:"url,omitempty"`
}

// Instructions are the binding instructions of a project.
type Instructions struct {
	// Hash is a fingerprint of the full instructions (ETag, instructions.changed).
	Hash  string        `json:"hash"`
	Pages []BindingPage `json:"pages"`
	// Markdown is all pages in one text (organization first).
	Markdown string `json:"markdown"`
}

// maxInstructions limits the text given to AIs.
const maxInstructions = 60_000

// bindingInstructions collects the binding pages of a project. Pages of
// other projects of the organization apply even to people who cannot open
// those projects: organization admins chose them for everyone.
func (s *Service) bindingInstructions(ctx context.Context, p store.Project) (Instructions, error) {
	pages, err := s.DB.BindingPages(ctx, p.ID, p.OrgID)
	if err != nil {
		return Instructions{}, err
	}
	out := Instructions{Pages: []BindingPage{}}
	var b strings.Builder
	// The organization's own text (Organization settings) comes first.
	if text := s.orgInstructionsText(ctx, p.OrgID); text != "" {
		name := p.OrgName
		if name == "" {
			name = p.OrgID
		}
		out.Pages = append(out.Pages, BindingPage{Ref: "org", Title: name, Scope: BindingOrg, URL: s.absLink("/orgs/" + p.OrgID)})
		fmt.Fprintf(&b, "## %s\n\n_(organization)_\n\n%s\n\n", name, text)
	}
	for _, bp := range pages {
		out.Pages = append(out.Pages, BindingPage{Ref: bp.Project + "/" + bp.Slug, Title: bp.Title, Scope: bp.Scope, Version: bp.Version,
			URL: s.absLink("/p/" + bp.Project + "/d/" + bp.Slug)})
		var c struct {
			Markdown string `json:"markdown"`
		}
		_ = json.Unmarshal(bp.Content, &c)
		fmt.Fprintf(&b, "## %s\n\n_(%s/%s, version %d, %s)_\n\n%s\n\n", bp.Title, bp.Project, bp.Slug, bp.Version, bp.Scope, strings.TrimSpace(c.Markdown))
	}
	out.Markdown = b.String()
	out.Hash = instructionsHash(out.Markdown)
	if len(out.Markdown) > maxInstructions {
		out.Markdown = out.Markdown[:maxInstructions] + "\n\n… (shortened – read the pages themselves)"
	}
	return out, nil
}

// ProjectInstructions returns a project's binding instructions (readers).
func (s *Service) ProjectInstructions(ctx context.Context, a Actor, ref string) (Instructions, error) {
	p, err := s.project(ctx, a, ref, store.RoleReader)
	if err != nil {
		return Instructions{}, err
	}
	return s.bindingInstructions(ctx, p)
}

// AgentsFile is the AGENTS.md a coding agent finds in a repository: the
// binding instructions with where they come from.
func (s *Service) AgentsFile(ctx context.Context, a Actor, ref string) (string, error) {
	p, err := s.project(ctx, a, ref, store.RoleReader)
	if err != nil {
		return "", err
	}
	in, err := s.bindingInstructions(ctx, p)
	if err != nil {
		return "", err
	}
	return s.agentsFile(p, in), nil
}

func (s *Service) agentsFile(p store.Project, in Instructions) string {
	head := resources.Prompt("agents-file")
	head = strings.NewReplacer("{project}", p.Name, "{url}", s.absLink("/p/"+p.Slug)).Replace(head)
	if len(in.Pages) == 0 {
		return head + "\n_No binding instructions yet._\n"
	}
	return head + "\n" + in.Markdown
}

// setBinding changes a page's binding scope: project scope needs project
// owners, organization scope organization admins; never AI clients.
func (s *Service) setBinding(ctx context.Context, a Actor, p store.Project, r *store.PageRule, scope string) error {
	if a.Via == "mcp" || a.Plugin != "" {
		return ErrForbidden
	}
	switch scope {
	case "", BindingProject, BindingOrg:
	default:
		return invalid("validation.binding_scope", nil, "binding must be empty, project or organization")
	}
	need := func(s2 string) error {
		switch s2 {
		case BindingProject:
			if p.Role != store.RoleOwner {
				return ErrForbidden
			}
		case BindingOrg:
			if p.OrgID == "" {
				return invalid("validation.binding_org", nil, "only pages of an organization's project can bind the organization")
			}
			if _, err := s.org(ctx, a, p.OrgID, store.OrgAdmin); err != nil {
				return ErrForbidden
			}
		}
		return nil
	}
	// Removing or changing needs the rights of the old and the new scope.
	if err := need(r.Binding); err != nil {
		return err
	}
	if err := need(scope); err != nil {
		return err
	}
	r.Binding = scope
	return nil
}

// absLink is an address in Phoedox, absolute when the public URL is known.
func (s *Service) absLink(path string) string {
	return strings.TrimRight(s.PublicURL, "/") + path
}
