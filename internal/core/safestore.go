package core

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/phoedox/phoedox/internal/store"
)

// Safe storage (ADR-0121): secret files of a project or an organization,
// sealed with the master key. Editors of a project (admins of an
// organization) put files in and see the list; reading the content needs a
// confirmed identity (checked by the server). AI clients run actions (sign,
// decrypt) or read a file only with an approval for one file, one AI
// session and a time window; owners (organization admins) approve, editors
// too when the project allows it.

// SafeMaxSize is the largest file in the safe storage.
const SafeMaxSize = 256 << 10

// Grant scopes.
const (
	SafeUse  = "use"  // sign or decrypt with the file's key
	SafeRead = "read" // read the file itself (covers use)
)

func safeEditorsKey(projectID string) string { return "safe.editors_approve:" + projectID }

func safeContext(id string) string { return "safe:" + id }

// SafeFileView is a file in a list.
type SafeFileView struct {
	store.SafeFile
	// Org: the file belongs to the project's organization.
	Org bool `json:"org,omitempty"`
	// CanManage: the person may read and delete it.
	CanManage bool `json:"canManage"`
}

// SafeRequestView is an AI session's request or approval.
type SafeRequestView struct {
	store.SafeGrant
	FileName string `json:"fileName"`
	UserName string `json:"userName"`
	// Client names the AI client ("chat", an OAuth app, a token).
	Client  string `json:"client"`
	Project string `json:"project,omitempty"` // slug of the project the AI worked in
}

// SafeListing is the safe storage of a project or an organization.
type SafeListing struct {
	Files    []SafeFileView    `json:"files"`
	Requests []SafeRequestView `json:"requests"`
	// CanApprove: the person decides AI requests here.
	CanApprove bool `json:"canApprove"`
	// EditorsApprove: editors may approve too (projects; owners change it).
	EditorsApprove bool `json:"editorsApprove"`
	CanSetEditors  bool `json:"canSetEditors"`
}

// SafePutInput stores a file; a file with the same name is replaced.
type SafePutInput struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Mime        string `json:"mime"`
	Content     []byte `json:"content"` // base64 in JSON
}

func (s *Service) safeEditorsApprove(ctx context.Context, projectID string) bool {
	v, _ := s.DB.Setting(ctx, safeEditorsKey(projectID), "false")
	return v == "true"
}

// safeProject loads a project for the safe storage: editors and owners
// only (readers see nothing).
func (s *Service) safeProject(ctx context.Context, a Actor, ref string) (store.Project, error) {
	p, err := s.project(ctx, a, ref, store.RoleReader)
	if err != nil {
		return p, err
	}
	if rank[p.Role] < rank[store.RoleEditor] {
		return p, ErrForbidden
	}
	return p, nil
}

// safeOrg loads an organization for its safe storage (its admins).
func (s *Service) safeOrg(ctx context.Context, a Actor, ref string) (store.Org, error) {
	if a.Via == "mcp" {
		return store.Org{}, ErrForbidden
	}
	return s.org(ctx, a, ref, store.OrgAdmin)
}

// safeManage checks that the actor may read or delete a file.
func (s *Service) safeManage(ctx context.Context, a Actor, f store.SafeFile) error {
	if f.ProjectID != "" {
		_, err := s.safeProject(ctx, a, f.ProjectID)
		return err
	}
	_, err := s.safeOrg(ctx, a, f.OrgID)
	return err
}

// safeApprover checks that a person (never an AI client) may decide
// requests for a file.
func (s *Service) safeApprover(ctx context.Context, a Actor, f store.SafeFile) error {
	if a.Via == "mcp" || a.Restricted() {
		return ErrForbidden
	}
	if f.ProjectID != "" {
		p, err := s.safeProject(ctx, a, f.ProjectID)
		if err != nil {
			return err
		}
		if p.Role == store.RoleOwner || s.safeEditorsApprove(ctx, p.ID) {
			return nil
		}
		return ErrForbidden
	}
	_, err := s.safeOrg(ctx, a, f.OrgID)
	return err
}

// SafeList lists a project's safe storage: its own files and those of its
// organization, and (for people who approve) the open AI requests.
func (s *Service) SafeList(ctx context.Context, a Actor, projectRef string) (SafeListing, error) {
	p, err := s.safeProject(ctx, a, projectRef)
	if err != nil {
		return SafeListing{}, err
	}
	out := SafeListing{Files: []SafeFileView{}, Requests: []SafeRequestView{}, EditorsApprove: s.safeEditorsApprove(ctx, p.ID)}
	out.CanApprove = a.Via != "mcp" && (p.Role == store.RoleOwner || out.EditorsApprove)
	out.CanSetEditors = a.Via != "mcp" && p.Role == store.RoleOwner
	fs, err := s.DB.SafeFiles(ctx, p.ID, p.OrgID)
	if err != nil {
		return out, err
	}
	orgAdmin := false
	if p.OrgID != "" && a.Via != "mcp" {
		_, e := s.safeOrg(ctx, a, p.OrgID)
		orgAdmin = e == nil
	}
	for _, f := range fs {
		org := f.OrgID != ""
		out.Files = append(out.Files, SafeFileView{SafeFile: f, Org: org, CanManage: a.Via != "mcp" && (!org || orgAdmin)})
	}
	if out.CanApprove {
		out.Requests = s.safeRequests(ctx, p.ID)
	}
	return out, nil
}

// OrgSafeList lists an organization's safe storage (its admins).
func (s *Service) OrgSafeList(ctx context.Context, a Actor, orgRef string) (SafeListing, error) {
	o, err := s.safeOrg(ctx, a, orgRef)
	if err != nil {
		return SafeListing{}, err
	}
	out := SafeListing{Files: []SafeFileView{}, CanApprove: true}
	fs, err := s.DB.SafeFiles(ctx, o.ID)
	if err != nil {
		return out, err
	}
	for _, f := range fs {
		out.Files = append(out.Files, SafeFileView{SafeFile: f, Org: true, CanManage: true})
	}
	out.Requests = s.safeRequests(ctx, o.ID)
	return out, nil
}

// safeRequests lists the open requests and running approvals of an owner.
func (s *Service) safeRequests(ctx context.Context, owner string) []SafeRequestView {
	gs, _ := s.DB.SafeGrantsFor(ctx, owner)
	out := []SafeRequestView{}
	now := time.Now()
	for _, g := range gs {
		if g.Status == "approved" && (g.ExpiresAt == nil || g.ExpiresAt.Before(now)) {
			continue
		}
		v := SafeRequestView{SafeGrant: g, Client: aiClientName(g.Session)}
		if f, err := s.DB.SafeFile(ctx, g.FileID); err == nil {
			v.FileName = f.Name
		}
		if u, err := s.DB.UserByID(ctx, g.UserID); err == nil {
			v.UserName = u.Name
		}
		if g.ProjectID != "" {
			if p, err := s.DB.ProjectFor(ctx, g.ProjectID, ""); err == nil {
				v.Project = p.Slug
			}
		}
		out = append(out, v)
	}
	return out
}

// aiClientName shortens an actor string ("mcp:<user>:<token>") to the kind
// of AI client.
func aiClientName(session string) string {
	parts := strings.SplitN(session, ":", 3)
	if len(parts) < 3 {
		return session
	}
	switch tok := parts[2]; {
	case strings.HasPrefix(tok, "chat:"):
		return "chat"
	case strings.HasPrefix(tok, "oauth:"):
		return "oauth"
	default:
		return "token"
	}
}

// SafePut stores a file in a project's (scope "project") or an
// organization's (scope "org") safe storage. Writing needs no approval.
func (s *Service) SafePut(ctx context.Context, a Actor, scope, ref string, in SafePutInput) (store.SafeFile, error) {
	f := store.SafeFile{}
	switch scope {
	case "project":
		p, err := s.safeProject(ctx, a, ref)
		if err != nil {
			return f, err
		}
		f.ProjectID = p.ID
	case "org":
		o, err := s.safeOrg(ctx, a, ref)
		if err != nil {
			return f, err
		}
		f.OrgID = o.ID
	default:
		return f, invalid("validation.safe_scope", nil, "scope is project or org")
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || len(name) > 200 || strings.ContainsAny(name, "/\\\x00") {
		return f, invalid("validation.safe_name", nil, "a file name without slashes is required")
	}
	if len(in.Content) == 0 {
		return f, invalid("validation.safe_empty", nil, "the file is empty")
	}
	if len(in.Content) > SafeMaxSize {
		return f, invalid("validation.safe_too_large", map[string]any{"max": SafeMaxSize >> 10}, "files in the safe storage hold at most %d KB", SafeMaxSize>>10)
	}
	now := store.Now()
	sum := sha256.Sum256(in.Content)
	f.ID, f.Name, f.Description, f.Size, f.SHA256 = newID(), name, excerpt(strings.TrimSpace(in.Description), 500), len(in.Content), hex.EncodeToString(sum[:])
	f.Mime = strings.TrimSpace(in.Mime)
	if f.Mime == "" {
		f.Mime = http.DetectContentType(in.Content)
	}
	if k, kind, err := parseSafeKey(in.Content); err == nil {
		f.KeyKind, f.PublicKey = kind, publicPEM(k)
	}
	f.CreatedBy, f.CreatedAt, f.UpdatedAt = a.User.ID, now, now
	// The id is part of the sealing context: seal with the id the row keeps.
	if old, err := s.DB.SafeFileByName(ctx, f.Owner(), name); err == nil {
		f.ID = old.ID
	}
	if s.Box == nil {
		return f, invalid("validation.safe_no_master_key", nil, "the instance has no master key to seal files")
	}
	sealed, err := s.Box.Seal(in.Content, safeContext(f.ID))
	if err != nil {
		return f, err
	}
	f.Data = sealed
	f, err = s.DB.SaveSafeFile(ctx, f)
	if err != nil {
		return f, err
	}
	s.event(ctx, a, "safe.put", f.ID, map[string]any{"project": f.ProjectID, "org": f.OrgID, "name": f.Name, "size": f.Size, "sha256": f.SHA256})
	return f, nil
}

// SafeContent returns a file's content to a person. The server checks
// the confirmed identity first; AI clients use SafeRead.
func (s *Service) SafeContent(ctx context.Context, a Actor, id string) (store.SafeFile, []byte, error) {
	if a.Via == "mcp" {
		return store.SafeFile{}, nil, ErrForbidden
	}
	f, err := s.DB.SafeFile(ctx, id)
	if err != nil {
		return f, nil, err
	}
	if err := s.safeManage(ctx, a, f); err != nil {
		return f, nil, err
	}
	data, err := s.Box.Open(f.Data, safeContext(f.ID))
	if err != nil {
		return f, nil, err
	}
	s.event(ctx, a, "safe.read", f.ID, map[string]any{"project": f.ProjectID, "org": f.OrgID, "name": f.Name})
	return f, data, nil
}

// SafeDelete removes a file (the server checks the confirmed identity).
func (s *Service) SafeDelete(ctx context.Context, a Actor, id string) error {
	if a.Via == "mcp" {
		return ErrForbidden
	}
	f, err := s.DB.SafeFile(ctx, id)
	if err != nil {
		return err
	}
	if err := s.safeManage(ctx, a, f); err != nil {
		return err
	}
	if err := s.DB.DeleteSafeFile(ctx, f.ID); err != nil {
		return err
	}
	s.event(ctx, a, "safe.delete", f.ID, map[string]any{"project": f.ProjectID, "org": f.OrgID, "name": f.Name})
	return nil
}

// SetSafeEditorsApprove lets editors approve AI requests (owners).
func (s *Service) SetSafeEditorsApprove(ctx context.Context, a Actor, projectRef string, on bool) error {
	if a.Via == "mcp" {
		return ErrForbidden
	}
	p, err := s.project(ctx, a, projectRef, store.RoleOwner)
	if err != nil {
		return err
	}
	if err := s.DB.SetSetting(ctx, safeEditorsKey(p.ID), map[bool]string{true: "true", false: "false"}[on], a.String()); err != nil {
		return err
	}
	s.event(ctx, a, "safe.editors_approve", p.ID, map[string]any{"project": p.ID, "on": on})
	return nil
}

// SafeDecide approves (for minutes, 5 to 1440; default 15) or denies an
// AI request. The server checks the confirmed identity first.
func (s *Service) SafeDecide(ctx context.Context, a Actor, id string, approve bool, minutes int) (store.SafeGrant, error) {
	g, err := s.DB.SafeGrant(ctx, id)
	if err != nil {
		return g, err
	}
	f, err := s.DB.SafeFile(ctx, g.FileID)
	if err != nil {
		return g, err
	}
	if err := s.safeApprover(ctx, a, f); err != nil {
		return g, err
	}
	if g.Status != "pending" {
		return g, invalid("validation.safe_decided", nil, "the request was decided already")
	}
	now := store.Now()
	g.DecidedBy, g.DecidedAt = a.User.ID, &now
	g.Status = "denied"
	if approve {
		if minutes <= 0 {
			minutes = 15
		}
		minutes = min(max(minutes, 5), 1440)
		until := store.Time{Time: now.Add(time.Duration(minutes) * time.Minute)}
		g.Status, g.ExpiresAt = "approved", &until
	}
	if err := s.DB.SaveSafeGrant(ctx, g); err != nil {
		return g, err
	}
	s.event(ctx, a, "safe."+map[bool]string{true: "approve", false: "deny"}[approve], f.ID,
		map[string]any{"project": f.ProjectID, "org": f.OrgID, "name": f.Name, "request": g.ID, "session": g.Session, "scope": g.Scope, "minutes": minutes})
	return g, nil
}

// SafeRevoke ends an approval early (or drops a pending request).
func (s *Service) SafeRevoke(ctx context.Context, a Actor, id string) (store.SafeGrant, error) {
	g, err := s.DB.SafeGrant(ctx, id)
	if err != nil {
		return g, err
	}
	f, err := s.DB.SafeFile(ctx, g.FileID)
	if err != nil {
		return g, err
	}
	if err := s.safeApprover(ctx, a, f); err != nil {
		return g, err
	}
	now := store.Now()
	g.Status, g.DecidedBy, g.DecidedAt, g.ExpiresAt = "revoked", a.User.ID, &now, &now
	if err := s.DB.SaveSafeGrant(ctx, g); err != nil {
		return g, err
	}
	s.event(ctx, a, "safe.revoke", f.ID, map[string]any{"project": f.ProjectID, "org": f.OrgID, "name": f.Name, "request": g.ID, "session": g.Session})
	return g, nil
}

// --- AI clients --------------------------------------------------------

// SafeAIResult is what an AI client gets: the result, or a note that a
// person must approve first (with the link to send them).
type SafeAIResult struct {
	Status  string `json:"status"` // ok | approval_needed | denied
	Message string `json:"message,omitempty"`
	Link    string `json:"link,omitempty"`
	File    string `json:"file"`
	// Results of the actions (base64 where binary).
	Signature string `json:"signature,omitempty"`
	Algorithm string `json:"algorithm,omitempty"`
	PublicKey string `json:"publicKey,omitempty"`
	Plaintext string `json:"plaintext,omitempty"`
	Content   string `json:"content,omitempty"`
	Encoding  string `json:"encoding,omitempty"` // text | base64
	// ExpiresAt: until when the approval holds.
	ExpiresAt *store.Time `json:"expiresAt,omitempty"`
}

// safeFileFor finds a file of a project or its organization by id or name.
func (s *Service) safeFileFor(ctx context.Context, p store.Project, ref string) (store.SafeFile, error) {
	if f, err := s.DB.SafeFile(ctx, ref); err == nil && (f.ProjectID == p.ID || (f.OrgID != "" && f.OrgID == p.OrgID)) {
		return f, nil
	}
	for _, owner := range []string{p.ID, p.OrgID} {
		if owner == "" {
			continue
		}
		if f, err := s.DB.SafeFileByName(ctx, owner, ref); err == nil {
			return f, nil
		}
	}
	return store.SafeFile{}, ErrNotFound
}

// safeLink is where people approve requests for a file.
func (s *Service) safeLink(ctx context.Context, f store.SafeFile, p store.Project) string {
	if f.OrgID != "" {
		if o, err := s.DB.OrgFor(ctx, f.OrgID, ""); err == nil {
			return s.PublicURL + "/orgs/" + o.Slug + "#safe-storage"
		}
	}
	return s.PublicURL + "/p/" + p.Slug + "/settings/safe-storage"
}

// safeGrantFor checks the AI session's approval for a file. Without one it
// files a request (once) and tells the approvers.
func (s *Service) safeGrantFor(ctx context.Context, a Actor, p store.Project, f store.SafeFile, scope, reason string) (SafeAIResult, bool) {
	res := SafeAIResult{File: f.Name, Link: s.safeLink(ctx, f, p)}
	session := a.String()
	gs, _ := s.DB.SafeGrantsOf(ctx, f.ID, session)
	now := time.Now()
	covers := func(g store.SafeGrant) bool { return g.Scope == scope || g.Scope == SafeRead }
	for _, g := range gs {
		if g.Status == "approved" && covers(g) && g.ExpiresAt != nil && g.ExpiresAt.After(now) {
			res.Status, res.ExpiresAt = "ok", g.ExpiresAt
			return res, true
		}
	}
	for _, g := range gs {
		if g.Status == "pending" && covers(g) {
			res.Status = "approval_needed"
			res.Message = "A person still has to approve this request. Ask the user to open the link, confirm it is them and approve; then call again."
			return res, false
		}
	}
	g := store.SafeGrant{ID: newID(), FileID: f.ID, Owner: f.Owner(), ProjectID: p.ID, Session: session, UserID: a.User.ID, Scope: scope,
		Reason: excerpt(strings.TrimSpace(reason), 300), Status: "pending", CreatedAt: store.Now()}
	if err := s.DB.SaveSafeGrant(ctx, g); err != nil {
		res.Status, res.Message = "denied", "the request could not be stored"
		return res, false
	}
	s.event(ctx, a, "safe.request", f.ID, map[string]any{"project": p.ID, "org": f.OrgID, "name": f.Name, "request": g.ID, "scope": scope, "reason": g.Reason})
	s.notifySafeApprovers(ctx, a, p, f, g, res.Link)
	res.Status = "approval_needed"
	res.Message = "Using this file needs a person's approval. Phoedox asked the people who may approve; tell the user to open the link, confirm it is them and approve (it then holds for a while), then call again."
	return res, false
}

// notifySafeApprovers tells owners (and editors when allowed) or the
// organization's admins about a request.
func (s *Service) notifySafeApprovers(ctx context.Context, a Actor, p store.Project, f store.SafeFile, g store.SafeGrant, link string) {
	n := Note{Kind: "safe.request", ProjectID: p.ID, Project: p.Name, Subject: g.ID, Title: f.Name, Body: g.Reason, Actor: a.User.Name,
		Link: strings.TrimPrefix(link, s.PublicURL)}
	if f.OrgID != "" {
		s.notifyOrgAdmins(ctx, f.OrgID, n)
		return
	}
	need := store.RoleOwner
	if s.safeEditorsApprove(ctx, p.ID) {
		need = store.RoleEditor
	}
	ms, _ := s.DB.ListMembers(ctx, p.ID)
	for _, m := range ms {
		if rank[m.Role] < rank[need] {
			continue
		}
		if u, err := s.DB.UserByID(ctx, m.UserID); err == nil {
			s.notify(ctx, u, n)
		}
	}
}

// safeForAI loads the project and file for an AI client's action.
func (s *Service) safeForAI(ctx context.Context, a Actor, projectRef, file string) (store.Project, store.SafeFile, error) {
	p, err := s.safeProject(ctx, a, projectRef)
	if err != nil {
		return p, store.SafeFile{}, err
	}
	f, err := s.safeFileFor(ctx, p, file)
	return p, f, err
}

func (s *Service) safeOpen(f store.SafeFile) ([]byte, error) {
	return s.Box.Open(f.Data, safeContext(f.ID))
}

// SafeSign signs a message with a key from the safe storage; the key
// never leaves Phoedox. scheme "pss" picks RSA-PSS for RSA keys.
func (s *Service) SafeSign(ctx context.Context, a Actor, projectRef, file string, msg []byte, scheme, reason string) (SafeAIResult, error) {
	p, f, err := s.safeForAI(ctx, a, projectRef, file)
	if err != nil {
		return SafeAIResult{}, err
	}
	if f.KeyKind == "" {
		return SafeAIResult{}, invalid("validation.safe_no_key", map[string]any{"file": f.Name}, "%s holds no private key Phoedox can use", f.Name)
	}
	res, ok := s.safeGrantFor(ctx, a, p, f, SafeUse, reason)
	if !ok {
		return res, nil
	}
	data, err := s.safeOpen(f)
	if err != nil {
		return res, err
	}
	k, kind, err := parseSafeKey(data)
	if err != nil {
		return res, invalid("validation.safe_no_key", map[string]any{"file": f.Name}, "%s holds no private key Phoedox can use", f.Name)
	}
	sig, alg, err := safeSign(k, kind, scheme, msg)
	if err != nil {
		return res, err
	}
	sum := sha256.Sum256(msg)
	s.event(ctx, a, "safe.sign", f.ID, map[string]any{"project": p.ID, "org": f.OrgID, "name": f.Name, "algorithm": alg, "sha256": hex.EncodeToString(sum[:])})
	res.Signature, res.Algorithm, res.PublicKey, res.Encoding = base64.StdEncoding.EncodeToString(sig), alg, f.PublicKey, "base64"
	return res, nil
}

// SafeDecrypt decrypts a value with an RSA key from the safe storage.
func (s *Service) SafeDecrypt(ctx context.Context, a Actor, projectRef, file string, ct []byte, scheme, reason string) (SafeAIResult, error) {
	p, f, err := s.safeForAI(ctx, a, projectRef, file)
	if err != nil {
		return SafeAIResult{}, err
	}
	if f.KeyKind != "rsa" {
		return SafeAIResult{}, invalid("validation.safe_no_rsa", map[string]any{"file": f.Name}, "%s holds no RSA key; only RSA keys decrypt", f.Name)
	}
	res, ok := s.safeGrantFor(ctx, a, p, f, SafeUse, reason)
	if !ok {
		return res, nil
	}
	data, err := s.safeOpen(f)
	if err != nil {
		return res, err
	}
	k, kind, err := parseSafeKey(data)
	if err != nil {
		return res, err
	}
	pt, alg, err := safeDecrypt(k, kind, scheme, ct)
	if err != nil {
		return res, invalid("validation.safe_decrypt", nil, "the value could not be decrypted with this key and scheme")
	}
	s.event(ctx, a, "safe.decrypt", f.ID, map[string]any{"project": p.ID, "org": f.OrgID, "name": f.Name, "algorithm": alg})
	res.Algorithm = alg
	res.Plaintext, res.Encoding = textOrBase64(pt)
	return res, nil
}

// SafeRead gives an AI client the file itself, with its own approval
// (scope read): the content then ends up in the AI's history.
func (s *Service) SafeRead(ctx context.Context, a Actor, projectRef, file, reason string) (SafeAIResult, error) {
	p, f, err := s.safeForAI(ctx, a, projectRef, file)
	if err != nil {
		return SafeAIResult{}, err
	}
	res, ok := s.safeGrantFor(ctx, a, p, f, SafeRead, reason)
	if !ok {
		return res, nil
	}
	data, err := s.safeOpen(f)
	if err != nil {
		return res, err
	}
	s.event(ctx, a, "safe.ai_read", f.ID, map[string]any{"project": p.ID, "org": f.OrgID, "name": f.Name})
	res.Content, res.Encoding = textOrBase64(data)
	return res, nil
}

// SafeFilesForAI lists the files an AI client may ask for (names, kinds
// and public keys only).
func (s *Service) SafeFilesForAI(ctx context.Context, a Actor, projectRef string) ([]SafeFileView, error) {
	l, err := s.SafeList(ctx, a, projectRef)
	if err != nil {
		return nil, err
	}
	return l.Files, nil
}

func textOrBase64(b []byte) (string, string) {
	if isText(b) {
		return string(b), "text"
	}
	return base64.StdEncoding.EncodeToString(b), "base64"
}

func isText(b []byte) bool {
	ct := http.DetectContentType(b)
	return strings.HasPrefix(ct, "text/") && !slices.Contains(b, 0)
}
