package core

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Writes to GitHub and Gitea/Forgejo for the hand-off (ADR-0094): branch,
// files, issue and finding the pull request a coding agent opens. They need
// the repository's token (a secret of the project environment).

// forgeError is an HTTP error answer of the forge.
type forgeError struct {
	Status int
	Body   string
}

func (e *forgeError) Error() string {
	msg := strings.TrimSpace(e.Body)
	var v struct {
		Message string `json:"message"`
	}
	if json.Unmarshal([]byte(msg), &v) == nil && v.Message != "" {
		msg = v.Message
	}
	if len(msg) > 200 {
		msg = msg[:200]
	}
	if msg == "" {
		return "HTTP " + strconv.Itoa(e.Status)
	}
	return "HTTP " + strconv.Itoa(e.Status) + ": " + msg
}

func forgeStatus(err error) int {
	var fe *forgeError
	if errors.As(err, &fe) {
		return fe.Status
	}
	return 0
}

// call sends a request with an optional JSON body and reads the answer.
func (f forge) call(ctx context.Context, method, path string, in, out any) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var body io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, f.repo.APIURL+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Phoedox")
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if f.repo.Provider == "github" {
		req.Header.Set("Accept", "application/vnd.github+json")
		req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
		if f.token != "" {
			req.Header.Set("Authorization", "Bearer "+f.token)
		}
	} else if f.token != "" {
		req.Header.Set("Authorization", "token "+f.token)
	}
	res, err := f.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		return err
	}
	if res.StatusCode >= 300 {
		return &forgeError{Status: res.StatusCode, Body: string(raw)}
	}
	if out == nil || len(raw) == 0 {
		return nil
	}
	return json.Unmarshal(raw, out)
}

// contentPath escapes each segment of a file path for the contents API.
func contentPath(p string) string {
	parts := strings.Split(strings.Trim(p, "/"), "/")
	for i, s := range parts {
		parts[i] = url.PathEscape(s)
	}
	return strings.Join(parts, "/")
}

// defaultBranch reads the repository's default branch.
func (f forge) defaultBranch(ctx context.Context) (string, error) {
	var v struct {
		DefaultBranch string `json:"default_branch"`
	}
	if err := f.call(ctx, http.MethodGet, f.repoPath(""), nil, &v); err != nil {
		return "", err
	}
	if v.DefaultBranch == "" {
		return "main", nil
	}
	return v.DefaultBranch, nil
}

// branchExists tells whether a branch exists.
func (f forge) branchExists(ctx context.Context, name string) (bool, error) {
	err := f.call(ctx, http.MethodGet, f.repoPath("/branches/"+url.PathEscape(name)), nil, nil)
	if forgeStatus(err) == http.StatusNotFound {
		return false, nil
	}
	return err == nil, err
}

// createBranch makes a branch from base unless it exists already.
func (f forge) createBranch(ctx context.Context, name, base string) (created bool, err error) {
	if ok, err := f.branchExists(ctx, name); err != nil || ok {
		return false, err
	}
	if f.repo.Provider == "github" {
		var ref struct {
			Object struct {
				SHA string `json:"sha"`
			} `json:"object"`
		}
		if err := f.call(ctx, http.MethodGet, f.repoPath("/git/ref/heads/"+url.PathEscape(base)), nil, &ref); err != nil {
			return false, fmt.Errorf("base branch %s: %w", base, err)
		}
		err = f.call(ctx, http.MethodPost, f.repoPath("/git/refs"), map[string]string{"ref": "refs/heads/" + name, "sha": ref.Object.SHA}, nil)
	} else {
		err = f.call(ctx, http.MethodPost, f.repoPath("/branches"), map[string]string{"new_branch_name": name, "old_branch_name": base}, nil)
	}
	if s := forgeStatus(err); s == http.StatusUnprocessableEntity || s == http.StatusConflict {
		return false, nil // made meanwhile
	}
	return err == nil, err
}

// readFile reads a file of a branch; ok is false when it does not exist.
func (f forge) readFile(ctx context.Context, path, ref string) (content, sha string, ok bool, err error) {
	var v struct {
		Type     string `json:"type"`
		Content  string `json:"content"`
		Encoding string `json:"encoding"`
		SHA      string `json:"sha"`
	}
	err = f.call(ctx, http.MethodGet, f.repoPath("/contents/"+contentPath(path)+"?ref="+url.QueryEscape(ref)), nil, &v)
	if forgeStatus(err) == http.StatusNotFound {
		return "", "", false, nil
	}
	if err != nil {
		return "", "", false, err
	}
	if v.Type != "" && v.Type != "file" {
		return "", "", false, fmt.Errorf("%s is not a file", path)
	}
	raw, err := base64.StdEncoding.DecodeString(strings.ReplaceAll(v.Content, "\n", ""))
	if err != nil {
		return "", "", false, err
	}
	return string(raw), v.SHA, true, nil
}

// writeFile creates or replaces a file on a branch as one commit; it does
// nothing when the content is the same.
func (f forge) writeFile(ctx context.Context, path, branch, content, message string) (changed bool, err error) {
	old, sha, exists, err := f.readFile(ctx, path, branch)
	if err != nil {
		return false, err
	}
	if exists && old == content {
		return false, nil
	}
	body := map[string]any{"message": message, "content": base64.StdEncoding.EncodeToString([]byte(content)), "branch": branch}
	method := http.MethodPut
	if exists {
		body["sha"] = sha
	} else if f.repo.Provider != "github" {
		method = http.MethodPost // Gitea creates with POST, updates with PUT
	}
	if err := f.call(ctx, method, f.repoPath("/contents/"+contentPath(path)), body, nil); err != nil {
		return false, fmt.Errorf("%s: %w", path, err)
	}
	return true, nil
}

// forgeIssue is an issue or pull request as the forge returns it.
type forgeIssue struct {
	Number   int     `json:"number"`
	HTMLURL  string  `json:"html_url"`
	State    string  `json:"state"`
	Title    string  `json:"title"`
	Body     string  `json:"body"`
	Merged   bool    `json:"merged"`
	MergedAt *string `json:"merged_at"`
	Head     struct {
		Ref string `json:"ref"`
	} `json:"head"`
}

// createIssue opens an issue; labels the repository does not have are
// skipped on Gitea (it needs label ids), GitHub creates them.
func (f forge) createIssue(ctx context.Context, title, body string, labels, assignees []string) (forgeIssue, error) {
	in := map[string]any{"title": title, "body": body}
	if len(assignees) > 0 {
		in["assignees"] = assignees
	}
	if len(labels) > 0 {
		if f.repo.Provider == "github" {
			in["labels"] = labels
		} else if ids := f.labelIDs(ctx, labels); len(ids) > 0 {
			in["labels"] = ids
		}
	}
	var out forgeIssue
	err := f.call(ctx, http.MethodPost, f.repoPath("/issues"), in, &out)
	if err != nil && len(assignees) > 0 && forgeStatus(err) == http.StatusUnprocessableEntity {
		// Unknown assignees: open the issue without them.
		delete(in, "assignees")
		err = f.call(ctx, http.MethodPost, f.repoPath("/issues"), in, &out)
	}
	return out, err
}

func (f forge) labelIDs(ctx context.Context, names []string) []int {
	var list []struct {
		ID   int    `json:"id"`
		Name string `json:"name"`
	}
	if err := f.call(ctx, http.MethodGet, f.repoPath("/labels?limit=100"), nil, &list); err != nil {
		return nil
	}
	want := map[string]bool{}
	for _, n := range names {
		want[strings.ToLower(n)] = true
	}
	var ids []int
	for _, l := range list {
		if want[strings.ToLower(l.Name)] {
			ids = append(ids, l.ID)
		}
	}
	return ids
}

// comment adds a comment to an issue or pull request.
func (f forge) comment(ctx context.Context, number int, body string) error {
	return f.call(ctx, http.MethodPost, f.repoPath(fmt.Sprintf("/issues/%d/comments", number)), map[string]string{"body": body}, nil)
}

// issue reads an issue.
func (f forge) issue(ctx context.Context, number int) (forgeIssue, error) {
	var out forgeIssue
	err := f.call(ctx, http.MethodGet, f.repoPath(fmt.Sprintf("/issues/%d", number)), nil, &out)
	return out, err
}

var issueRefRe = regexp.MustCompile(`#(\d+)\b`)

// matchesHandoff tells whether a pull request belongs to a hand-off.
func matchesHandoff(pr forgeIssue, branch string, issue int) bool {
	if branch != "" && pr.Head.Ref == branch {
		return true
	}
	if issue <= 0 {
		return false
	}
	n := strconv.Itoa(issue)
	if regexp.MustCompile(`(^|[/_-])issue-` + n + `($|[^0-9])`).MatchString(pr.Head.Ref) {
		return true
	}
	for _, m := range issueRefRe.FindAllStringSubmatch(pr.Title+"\n"+pr.Body, -1) {
		if m[1] == n {
			return true
		}
	}
	return false
}

// merged tells whether a pull request from a list or read was merged.
func (pr forgeIssue) merged() bool {
	return pr.Merged || (pr.MergedAt != nil && *pr.MergedAt != "")
}

// FileChange is a file a run changed: new content, or deleted.
type FileChange struct {
	Path    string `json:"path"`
	Content []byte `json:"content,omitempty"`
	Deleted bool   `json:"deleted,omitempty"`
}

// commitFiles writes several changes as one commit on a branch and returns
// its SHA (GitHub: Git data API; Gitea/Forgejo: the change-files API).
func (f forge) commitFiles(ctx context.Context, branch, message string, changes []FileChange) (string, error) {
	if f.repo.Provider != "github" {
		type op struct {
			Operation string `json:"operation"`
			Path      string `json:"path"`
			Content   string `json:"content,omitempty"`
			SHA       string `json:"sha,omitempty"`
		}
		var ops []op
		for _, c := range changes {
			_, sha, exists, err := f.readFile(ctx, c.Path, branch)
			if err != nil {
				return "", err
			}
			switch {
			case c.Deleted && !exists:
				continue
			case c.Deleted:
				ops = append(ops, op{Operation: "delete", Path: c.Path, SHA: sha})
			case exists:
				ops = append(ops, op{Operation: "update", Path: c.Path, SHA: sha, Content: base64.StdEncoding.EncodeToString(c.Content)})
			default:
				ops = append(ops, op{Operation: "create", Path: c.Path, Content: base64.StdEncoding.EncodeToString(c.Content)})
			}
		}
		if len(ops) == 0 {
			return "", nil
		}
		var out struct {
			Commit struct {
				SHA string `json:"sha"`
			} `json:"commit"`
		}
		err := f.call(ctx, http.MethodPost, f.repoPath("/contents"), map[string]any{"branch": branch, "message": message, "files": ops}, &out)
		return out.Commit.SHA, err
	}
	var ref struct {
		Object struct {
			SHA string `json:"sha"`
		} `json:"object"`
	}
	if err := f.call(ctx, http.MethodGet, f.repoPath("/git/ref/heads/"+url.PathEscape(branch)), nil, &ref); err != nil {
		return "", err
	}
	var parent struct {
		Tree struct {
			SHA string `json:"sha"`
		} `json:"tree"`
	}
	if err := f.call(ctx, http.MethodGet, f.repoPath("/git/commits/"+ref.Object.SHA), nil, &parent); err != nil {
		return "", err
	}
	type entry struct {
		Path string  `json:"path"`
		Mode string  `json:"mode"`
		Type string  `json:"type"`
		SHA  *string `json:"sha"`
	}
	var tree []entry
	for _, c := range changes {
		e := entry{Path: c.Path, Mode: "100644", Type: "blob"}
		if !c.Deleted {
			var blob struct {
				SHA string `json:"sha"`
			}
			if err := f.call(ctx, http.MethodPost, f.repoPath("/git/blobs"), map[string]string{"content": base64.StdEncoding.EncodeToString(c.Content), "encoding": "base64"}, &blob); err != nil {
				return "", err
			}
			e.SHA = &blob.SHA
		}
		tree = append(tree, e)
	}
	if len(tree) == 0 {
		return "", nil
	}
	var t, commit struct {
		SHA string `json:"sha"`
	}
	if err := f.call(ctx, http.MethodPost, f.repoPath("/git/trees"), map[string]any{"base_tree": parent.Tree.SHA, "tree": tree}, &t); err != nil {
		return "", err
	}
	if err := f.call(ctx, http.MethodPost, f.repoPath("/git/commits"), map[string]any{"message": message, "tree": t.SHA, "parents": []string{ref.Object.SHA}}, &commit); err != nil {
		return "", err
	}
	if err := f.call(ctx, http.MethodPatch, f.repoPath("/git/refs/heads/"+url.PathEscape(branch)), map[string]any{"sha": commit.SHA}, nil); err != nil {
		return "", err
	}
	return commit.SHA, nil
}

// createPull opens a pull request from head to base, or returns the open
// one of that branch.
func (f forge) createPull(ctx context.Context, head, base, title, body string) (forgeIssue, error) {
	var pr forgeIssue
	err := f.call(ctx, http.MethodPost, f.repoPath("/pulls"), map[string]string{"head": head, "base": base, "title": title, "body": body}, &pr)
	if s := forgeStatus(err); s == http.StatusUnprocessableEntity || s == http.StatusConflict {
		var list []forgeIssue
		q := "/pulls?state=open&per_page=50"
		if f.repo.Provider != "github" {
			q = "/pulls?state=open&limit=50"
		}
		if lerr := f.call(ctx, http.MethodGet, f.repoPath(q), nil, &list); lerr == nil {
			for _, x := range list {
				if x.Head.Ref == head {
					return x, nil
				}
			}
		}
	}
	return pr, err
}

// archive streams a .tar.gz of a branch into w (at most max bytes).
func (f forge) archive(ctx context.Context, ref string, w io.Writer, max int64) error {
	path := f.repoPath("/tarball/" + url.PathEscape(ref))
	if f.repo.Provider != "github" {
		path = f.repoPath("/archive/" + url.PathEscape(ref) + ".tar.gz")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, f.repo.APIURL+path, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "Phoedox")
	if f.token != "" {
		if f.repo.Provider == "github" {
			req.Header.Set("Authorization", "Bearer "+f.token)
		} else {
			req.Header.Set("Authorization", "token "+f.token)
		}
	}
	res, err := f.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		return &forgeError{Status: res.StatusCode}
	}
	n, err := io.Copy(w, io.LimitReader(res.Body, max+1))
	if err == nil && n > max {
		return fmt.Errorf("the repository archive is larger than %d MB", max>>20)
	}
	return err
}
