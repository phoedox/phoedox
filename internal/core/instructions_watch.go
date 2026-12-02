package core

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"slices"
)

// Tools that keep AGENTS.md or their prompts in step with the binding
// instructions learn about changes from the event instructions.changed
// (webhook instructions.changed, live kind instructions.change). It fires
// when what /instructions returns for a project really changed: a binding
// page published, restored or deleted, the binding flag set or removed, an
// organization-wide page in another project of the organization, or the
// organization's own text. Saving a draft or changing a review date does
// not count.

// instructionKinds are the events that can change binding instructions.
var instructionKinds = []string{
	"document.update", "document.live", "document.draft_publish", "document.delete",
	"document.restore", "document.restore_version", "document.rules", "document.move",
	"org.instructions",
}

func instructionsHash(markdown string) string {
	sum := sha256.Sum256([]byte(markdown))
	return hex.EncodeToString(sum[:16])
}

// emptyInstructionsHash is the fingerprint of a project without binding instructions.
var emptyInstructionsHash = instructionsHash("")

func instructionsKey(projectID string) string { return "instructions_hash:" + projectID }

// checkInstructions compares the fingerprint of the projects an event can
// touch with the last one and announces a change.
func (s *Service) checkInstructions(ctx context.Context, a Actor, kind, subject, projectID string) {
	if !slices.Contains(instructionKinds, kind) {
		return
	}
	var orgID string
	if kind == "org.instructions" {
		orgID = subject
	} else if projectID != "" {
		p, err := s.DB.ProjectByID(ctx, projectID)
		if err != nil {
			return
		}
		orgID = p.OrgID
	}
	ids := []string{}
	if projectID != "" && kind != "org.instructions" {
		ids = append(ids, projectID)
	}
	if orgID != "" && (kind == "org.instructions" || s.orgPartChanged(ctx, a, orgID)) {
		more, _ := s.DB.OrgProjectIDs(ctx, orgID)
		for _, id := range more {
			if !slices.Contains(ids, id) {
				ids = append(ids, id)
			}
		}
	}
	for _, id := range ids {
		s.checkProjectInstructions(ctx, a, id, kind, subject)
	}
}

// orgPartChanged reports whether the organization-wide part (its own text
// and pages binding for the whole organization) changed, and remembers it.
func (s *Service) orgPartChanged(ctx context.Context, a Actor, orgID string) bool {
	pages, err := s.DB.BindingPages(ctx, "", orgID)
	if err != nil {
		return false
	}
	h := sha256.New()
	h.Write([]byte(s.orgInstructionsText(ctx, orgID)))
	for _, bp := range pages {
		h.Write([]byte{0})
		h.Write([]byte(bp.DocumentID))
		h.Write(bp.Content)
		h.Write([]byte(bp.Title))
	}
	now := hex.EncodeToString(h.Sum(nil)[:16])
	key := "instructions_hash:org:" + orgID
	was, _ := s.DB.Setting(ctx, key, "")
	if was == now {
		return false
	}
	_ = s.DB.SetSetting(ctx, key, now, a.String())
	return was != "" || len(pages) > 0
}

func (s *Service) checkProjectInstructions(ctx context.Context, a Actor, projectID, cause, subject string) {
	p, err := s.DB.ProjectFor(ctx, projectID, "")
	if err != nil {
		return
	}
	in, err := s.bindingInstructions(ctx, p)
	if err != nil {
		return
	}
	was, _ := s.DB.Setting(ctx, instructionsKey(p.ID), emptyInstructionsHash)
	if was == in.Hash {
		return
	}
	if err := s.DB.SetSetting(ctx, instructionsKey(p.ID), in.Hash, a.String()); err != nil {
		return
	}
	refs := make([]string, 0, len(in.Pages))
	for _, bp := range in.Pages {
		refs = append(refs, bp.Ref)
	}
	s.event(ctx, a, "instructions.change", p.ID, map[string]any{
		"project": p.Slug, "hash": in.Hash, "previous": was, "pages": refs, "cause": cause, "subject": subject,
		"url": s.absLink("/api/v1/projects/" + p.Slug + "/instructions"),
	})
}
