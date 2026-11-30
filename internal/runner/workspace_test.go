package runner

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func archive(t *testing.T, files map[string]string, extra ...*tar.Header) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	_ = tw.WriteHeader(&tar.Header{Name: "acme-app-abc123/", Typeflag: tar.TypeDir, Mode: 0o755})
	for name, body := range files {
		if err := tw.WriteHeader(&tar.Header{Name: "acme-app-abc123/" + name, Typeflag: tar.TypeReg, Mode: 0o644, Size: int64(len(body))}); err != nil {
			t.Fatal(err)
		}
		_, _ = tw.Write([]byte(body))
	}
	for _, h := range extra {
		_ = tw.WriteHeader(h)
	}
	_ = tw.Close()
	_ = gz.Close()
	return buf.Bytes()
}

func in(v any) json.RawMessage { b, _ := json.Marshal(v); return b }

func TestWorkspace(t *testing.T) {
	ctx := context.Background()
	ws, err := New(filepath.Join(t.TempDir(), "run1"), false)
	if err != nil {
		t.Fatal(err)
	}
	data := archive(t, map[string]string{"README.md": "# App\n", "src/main.go": "package main\n\nfunc main() {}\n", "docs/phoedox/claims.md": "# Package\n", "old.txt": "x"},
		&tar.Header{Name: "acme-app-abc123/evil", Typeflag: tar.TypeSymlink, Linkname: "/etc"},
		&tar.Header{Name: "acme-app-abc123/../escape.txt", Typeflag: tar.TypeReg, Size: 0})
	n, err := ws.Extract(bytes.NewReader(data))
	if err != nil || n != 4 { // ../escape.txt is skipped
		t.Fatalf("extract: %d %v", n, err)
	}
	if _, err := os.Lstat(filepath.Join(ws.Root, "evil")); err == nil {
		t.Fatal("symlink unpacked")
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(ws.Root), "escape.txt")); err == nil {
		t.Fatal("file outside the workspace")
	}

	out, ok := ws.Do(ctx, "list_files", nil)
	if !ok || !strings.Contains(out, "src/main.go") || !strings.Contains(out, "src/") {
		t.Fatalf("list: %q", out)
	}
	if out, ok = ws.Do(ctx, "read_file", in(map[string]any{"path": "src/main.go", "offset": 3, "limit": 1})); !ok || out != "3\tfunc main() {}\n" {
		t.Fatalf("read lines: %q", out)
	}
	if out, ok = ws.Do(ctx, "search", in(map[string]any{"pattern": "func \\w+"})); !ok || out != "src/main.go:3: func main() {}" {
		t.Fatalf("search: %q", out)
	}
	for _, bad := range []string{"../x", "/../../etc/passwd", "src/../../x", ".git/config", "/.git/HEAD"} {
		if out, ok := ws.Do(ctx, "write_file", in(map[string]any{"path": bad, "content": "x"})); ok {
			t.Errorf("wrote %s: %s", bad, out)
		}
	}
	if runtime.GOOS != "windows" {
		// A link the agent cannot make, but a repository could contain: refused.
		_ = os.Symlink(t.TempDir(), filepath.Join(ws.Root, "link"))
		if _, ok := ws.Do(ctx, "write_file", in(map[string]any{"path": "link/x", "content": "x"})); ok {
			t.Error("wrote through a symbolic link")
		}
		_ = os.Remove(filepath.Join(ws.Root, "link"))
	}
	if _, ok := ws.Do(ctx, "edit_file", in(map[string]any{"path": "src/main.go", "old": "func main() {}", "new": "func main() { run() }"})); !ok {
		t.Fatal("edit")
	}
	if out, ok := ws.Do(ctx, "edit_file", in(map[string]any{"path": "src/main.go", "old": "nothing", "new": "x"})); ok || !strings.Contains(out, "not found") {
		t.Fatalf("edit missing: %q", out)
	}
	if _, ok := ws.Do(ctx, "write_file", in(map[string]any{"path": "src/claims/claims.go", "content": "package claims\n"})); !ok {
		t.Fatal("write")
	}
	if _, ok := ws.Do(ctx, "delete_file", in(map[string]any{"path": "old.txt"})); !ok {
		t.Fatal("delete")
	}
	if out, ok := ws.Do(ctx, "run_command", in(map[string]any{"command": "echo hi"})); ok || !strings.Contains(out, "switched off") {
		t.Fatalf("command without permission: %q", out)
	}
	ch, err := ws.Changes()
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, c := range ch {
		got = append(got, c.Path+map[bool]string{true: " deleted", false: ""}[c.Deleted])
	}
	if strings.Join(got, ",") != "old.txt deleted,src/claims/claims.go,src/main.go" {
		t.Fatalf("changes: %v", got)
	}
	if err := ws.Remove(); err != nil {
		t.Fatal(err)
	}
}

func TestWorkspaceCommands(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("sh")
	}
	ws, _ := New(t.TempDir(), true)
	t.Setenv("PHOEDOX_RUNNER_TOKEN", "secret")
	out, ok := ws.Do(context.Background(), "run_command", in(map[string]any{"command": "echo hi; echo token=$PHOEDOX_RUNNER_TOKEN"}))
	if !ok || !strings.Contains(out, "exit code 0") || !strings.Contains(out, "hi") || strings.Contains(out, "secret") {
		t.Fatalf("command: %q", out)
	}
	if out, ok := ws.Do(context.Background(), "run_command", in(map[string]any{"command": "exit 3"})); ok || !strings.Contains(out, "exit code 3") {
		t.Fatalf("failing command: %q", out)
	}
}
