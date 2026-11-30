// Package runner is the customer's side of a coding agent run through
// Phoedox (ADR-0094): a throw-away folder with the branch's source, the
// file tools the agent calls, optional commands, and the changed files at
// the end. It never holds AI keys or the repository's token.
package runner

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"
)

// Limits of the workspace.
const (
	MaxFile        = 4 << 20  // a single file read or written
	MaxOutput      = 64 << 10 // tool output sent to the AI
	maxExtract     = 1 << 30  // the unpacked source
	maxSearchHits  = 200
	defaultListMax = 400
)

// Change is a file the agent changed (content as base64 in JSON).
type Change struct {
	Path    string `json:"path"`
	Content []byte `json:"content,omitempty"`
	Deleted bool   `json:"deleted,omitempty"`
}

// Workspace is the folder of one run.
type Workspace struct {
	Root string
	// Commands allows run_command; Timeout limits each command.
	Commands bool
	Timeout  time.Duration
	orig     map[string][32]byte
}

// New makes an empty workspace folder.
func New(root string, commands bool) (*Workspace, error) {
	if err := os.MkdirAll(root, 0o700); err != nil {
		return nil, err
	}
	abs, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	abs, err = filepath.EvalSymlinks(abs)
	if err != nil {
		return nil, err
	}
	return &Workspace{Root: abs, Commands: commands, Timeout: 5 * time.Minute, orig: map[string][32]byte{}}, nil
}

// Extract unpacks a .tar.gz of the source (GitHub and Gitea put everything
// in one top folder, which is dropped) and remembers every file's hash.
func (w *Workspace) Extract(r io.Reader) (int, error) {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return 0, err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	var total int64
	files := 0
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return files, err
		}
		name := strings.TrimPrefix(filepath.ToSlash(h.Name), "./")
		if i := strings.IndexByte(name, '/'); i >= 0 {
			name = name[i+1:]
		} else {
			continue // the top folder itself (or pax headers)
		}
		if name == "" || h.Typeflag == tar.TypeXGlobalHeader {
			continue
		}
		dst, err := w.resolve(name)
		if err != nil {
			continue // unsafe names are skipped
		}
		switch h.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(dst, 0o755); err != nil {
				return files, err
			}
		case tar.TypeReg:
			if total += h.Size; total > maxExtract {
				return files, errors.New("the source is too large")
			}
			if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
				return files, err
			}
			data, err := io.ReadAll(io.LimitReader(tr, h.Size))
			if err != nil {
				return files, err
			}
			mode := os.FileMode(0o644)
			if h.Mode&0o111 != 0 {
				mode = 0o755
			}
			if err := os.WriteFile(dst, data, mode); err != nil {
				return files, err
			}
			w.orig[filepath.ToSlash(rel(w.Root, dst))] = sha256.Sum256(data)
			files++
		default:
			// Links and devices are not unpacked: they could point outside.
		}
	}
	return files, nil
}

func rel(root, p string) string {
	r, err := filepath.Rel(root, p)
	if err != nil {
		return p
	}
	return r
}

// resolve turns a repository path into one inside the workspace; .git and
// paths that leave the folder (also through symbolic links) are refused.
func (w *Workspace) resolve(p string) (string, error) {
	p = strings.TrimSpace(strings.ReplaceAll(p, "\\", "/"))
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." {
			return "", fmt.Errorf("%s: paths must not contain ..", p)
		}
	}
	clean := filepath.Clean("/" + p)
	if clean == "/" {
		return w.Root, nil
	}
	parts := strings.Split(strings.TrimPrefix(filepath.ToSlash(clean), "/"), "/")
	if parts[0] == ".git" {
		return "", fmt.Errorf("%s: the .git folder is not available", p)
	}
	full := filepath.Join(w.Root, filepath.FromSlash(strings.Join(parts, "/")))
	// The nearest existing parent must stay inside the root.
	dir := full
	for {
		if _, err := os.Lstat(dir); err == nil {
			break
		}
		next := filepath.Dir(dir)
		if next == dir {
			break
		}
		dir = next
	}
	real, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return "", err
	}
	if real != w.Root && !strings.HasPrefix(real, w.Root+string(filepath.Separator)) {
		return "", fmt.Errorf("%s is outside the repository", p)
	}
	return full, nil
}

// Do runs one tool and returns its output for the AI; ok is false for errors.
func (w *Workspace) Do(ctx context.Context, tool string, input json.RawMessage) (string, bool) {
	var in struct {
		Path    string `json:"path"`
		Depth   int    `json:"depth"`
		Offset  int    `json:"offset"`
		Limit   int    `json:"limit"`
		Pattern string `json:"pattern"`
		Content string `json:"content"`
		Old     string `json:"old"`
		New     string `json:"new"`
		Command string `json:"command"`
	}
	if len(input) > 0 {
		if err := json.Unmarshal(input, &in); err != nil {
			return "invalid input: " + err.Error(), false
		}
	}
	var out string
	var err error
	switch tool {
	case "list_files":
		out, err = w.list(in.Path, in.Depth)
	case "read_file":
		out, err = w.read(in.Path, in.Offset, in.Limit)
	case "search":
		out, err = w.search(in.Pattern, in.Path)
	case "write_file":
		err = w.write(in.Path, in.Content)
		out = "written"
	case "edit_file":
		err = w.edit(in.Path, in.Old, in.New)
		out = "edited"
	case "delete_file":
		var p string
		if p, err = w.resolve(in.Path); err == nil {
			err = os.Remove(p)
		}
		out = "deleted"
	case "run_command":
		if !w.Commands {
			return "commands are switched off on this runner (it was started with --no-commands)", false
		}
		return w.command(ctx, in.Command)
	default:
		return "unknown tool " + tool, false
	}
	if err != nil {
		return err.Error(), false
	}
	return truncate(out), true
}

func truncate(s string) string {
	if len(s) > MaxOutput {
		return s[:MaxOutput] + "\n… (cut)"
	}
	return s
}

func (w *Workspace) list(p string, depth int) (string, error) {
	root, err := w.resolve(p)
	if err != nil {
		return "", err
	}
	if depth <= 0 {
		depth = 2
	}
	var lines []string
	base := strings.Count(root, string(filepath.Separator))
	err = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil || path == root {
			return nil
		}
		if d.IsDir() && (d.Name() == ".git" || d.Name() == "node_modules") {
			return filepath.SkipDir
		}
		if strings.Count(path, string(filepath.Separator))-base > depth {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		r := filepath.ToSlash(rel(w.Root, path))
		if d.IsDir() {
			r += "/"
		}
		lines = append(lines, r)
		if len(lines) >= defaultListMax {
			return errors.New("stop")
		}
		return nil
	})
	if err != nil && err.Error() != "stop" {
		return "", err
	}
	sort.Strings(lines)
	if len(lines) >= defaultListMax {
		lines = append(lines, "… (more; list a sub-folder)")
	}
	return strings.Join(lines, "\n"), nil
}

func (w *Workspace) read(p string, offset, limit int) (string, error) {
	full, err := w.resolve(p)
	if err != nil {
		return "", err
	}
	st, err := os.Stat(full)
	if err != nil {
		return "", err
	}
	if st.IsDir() {
		return "", fmt.Errorf("%s is a folder", p)
	}
	if st.Size() > MaxFile {
		return "", fmt.Errorf("%s is larger than %d MB", p, MaxFile>>20)
	}
	data, err := os.ReadFile(full)
	if err != nil {
		return "", err
	}
	if bytes.IndexByte(data, 0) >= 0 {
		return "", fmt.Errorf("%s is a binary file", p)
	}
	if offset <= 0 && limit <= 0 {
		return string(data), nil
	}
	lines := strings.Split(string(data), "\n")
	from := max(offset-1, 0)
	to := len(lines)
	if limit > 0 {
		to = min(from+limit, len(lines))
	}
	if from >= len(lines) {
		return "", nil
	}
	var b strings.Builder
	for i := from; i < to; i++ {
		fmt.Fprintf(&b, "%d\t%s\n", i+1, lines[i])
	}
	return b.String(), nil
}

func (w *Workspace) search(pattern, p string) (string, error) {
	re, err := regexp.Compile(pattern)
	if err != nil {
		return "", err
	}
	root, err := w.resolve(p)
	if err != nil {
		return "", err
	}
	var hits []string
	err = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if d.Name() == ".git" || d.Name() == "node_modules" || d.Name() == "vendor" {
				return filepath.SkipDir
			}
			return nil
		}
		if info, err := d.Info(); err != nil || info.Size() > MaxFile {
			return nil
		}
		f, err := os.Open(path)
		if err != nil {
			return nil
		}
		defer f.Close()
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 64<<10), 1<<20)
		n := 0
		for sc.Scan() {
			n++
			line := sc.Text()
			if strings.IndexByte(line, 0) >= 0 {
				return nil // binary
			}
			if re.MatchString(line) {
				if len(line) > 300 {
					line = line[:300] + "…"
				}
				hits = append(hits, fmt.Sprintf("%s:%d: %s", filepath.ToSlash(rel(w.Root, path)), n, line))
				if len(hits) >= maxSearchHits {
					return errors.New("stop")
				}
			}
		}
		return nil
	})
	if err != nil && err.Error() != "stop" {
		return "", err
	}
	if len(hits) == 0 {
		return "no matches", nil
	}
	return strings.Join(hits, "\n"), nil
}

func (w *Workspace) write(p, content string) error {
	if len(content) > MaxFile {
		return fmt.Errorf("the content is larger than %d MB", MaxFile>>20)
	}
	full, err := w.resolve(p)
	if err != nil {
		return err
	}
	if full == w.Root {
		return errors.New("a path is needed")
	}
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		return err
	}
	return os.WriteFile(full, []byte(content), 0o644)
}

func (w *Workspace) edit(p, old, repl string) error {
	full, err := w.resolve(p)
	if err != nil {
		return err
	}
	data, err := os.ReadFile(full)
	if err != nil {
		return err
	}
	switch n := strings.Count(string(data), old); {
	case old == "":
		return errors.New("old must not be empty")
	case n == 0:
		return fmt.Errorf("old was not found in %s", p)
	case n > 1:
		return fmt.Errorf("old occurs %d times in %s; give more context", n, p)
	}
	return os.WriteFile(full, []byte(strings.Replace(string(data), old, repl, 1)), 0o644)
}

func (w *Workspace) command(ctx context.Context, cmd string) (string, bool) {
	if strings.TrimSpace(cmd) == "" {
		return "no command", false
	}
	ctx, cancel := context.WithTimeout(ctx, w.Timeout)
	defer cancel()
	var c *exec.Cmd
	if runtime.GOOS == "windows" {
		c = exec.CommandContext(ctx, "cmd", "/C", cmd)
	} else {
		c = exec.CommandContext(ctx, "sh", "-c", cmd)
	}
	c.Dir = w.Root
	var env []string
	for _, e := range os.Environ() {
		if !strings.HasPrefix(e, "PHOEDOX_RUNNER_TOKEN=") {
			env = append(env, e)
		}
	}
	c.Env = env
	out, err := c.CombinedOutput()
	code := 0
	if err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			code = ee.ExitCode()
		} else {
			return truncate(string(out) + "\n" + err.Error()), false
		}
	}
	if ctx.Err() != nil {
		return truncate(string(out) + "\n(timed out)"), false
	}
	return truncate(fmt.Sprintf("exit code %d\n%s", code, out)), code == 0
}

// Changes lists the files that differ from the source: new or changed
// files with their content, and deleted ones.
func (w *Workspace) Changes() ([]Change, error) {
	var out []Change
	seen := map[string]bool{}
	err := filepath.WalkDir(w.Root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if d.Name() == ".git" && path != w.Root {
				return filepath.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		r := filepath.ToSlash(rel(w.Root, path))
		seen[r] = true
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if h, ok := w.orig[r]; ok && h == sha256.Sum256(data) {
			return nil
		}
		out = append(out, Change{Path: r, Content: data})
		return nil
	})
	if err != nil {
		return nil, err
	}
	for p := range w.orig {
		if !seen[p] {
			out = append(out, Change{Path: p, Deleted: true})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	return out, nil
}

// Remove deletes the workspace.
func (w *Workspace) Remove() error {
	return os.RemoveAll(w.Root)
}
