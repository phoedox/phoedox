package runner

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Op is work from Phoedox (see core.RunnerOp).
type Op struct {
	ID     string          `json:"id"`
	Run    string          `json:"run"`
	Kind   string          `json:"kind"`
	Tool   string          `json:"tool,omitempty"`
	Input  json.RawMessage `json:"input,omitempty"`
	Source string          `json:"source,omitempty"`
}

// Result answers an op (see core.RunnerResult).
type Result struct {
	OK      bool     `json:"ok"`
	Output  string   `json:"output,omitempty"`
	Changes []Change `json:"changes,omitempty"`
}

// Client asks a Phoedox instance for work and runs it.
type Client struct {
	URL      string // https://phoedox.example.com
	Token    string // phxr_…
	WorkDir  string
	Commands bool
	Timeout  time.Duration // per command
	Version  string
	HTTP     *http.Client

	mu   sync.Mutex
	runs map[string]*Workspace
}

var runIDRe = regexp.MustCompile(`^[0-9A-Za-z]{10,40}$`)

func (c *Client) do(ctx context.Context, method, path string, body any, out any) error {
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(c.URL, "/")+path, r)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Phoedox", "1")
	res, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 2000))
		return fmt.Errorf("%s %s: HTTP %d %s", method, path, res.StatusCode, strings.TrimSpace(string(msg)))
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(res.Body).Decode(out)
}

// Run asks for work until ctx ends, with a pause after errors.
func (c *Client) Run(ctx context.Context) error {
	if c.HTTP == nil {
		c.HTTP = &http.Client{Timeout: 15 * time.Minute}
	}
	c.runs = map[string]*Workspace{}
	host, _ := os.Hostname()
	backoff := time.Second
	for ctx.Err() == nil {
		var resp struct {
			Ops []Op `json:"ops"`
		}
		err := c.do(ctx, http.MethodPost, "/api/v1/runner/poll?wait=25", map[string]any{"version": c.Version, "hostname": host, "commands": c.Commands}, &resp)
		if err != nil {
			if ctx.Err() != nil {
				break
			}
			slog.Warn("asking for work failed", "err", err, "retry", backoff)
			select {
			case <-ctx.Done():
			case <-time.After(backoff):
			}
			backoff = min(backoff*2, time.Minute)
			continue
		}
		backoff = time.Second
		for _, op := range resp.Ops {
			go c.handle(ctx, op)
		}
	}
	return ctx.Err()
}

func (c *Client) workspace(run string) *Workspace {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.runs[run]
}

func (c *Client) handle(ctx context.Context, op Op) {
	res := c.exec(ctx, op)
	if err := c.do(ctx, http.MethodPost, "/api/v1/runner/ops/"+op.ID, res, nil); err != nil {
		slog.Warn("sending a result failed", "op", op.ID, "err", err)
	}
}

func (c *Client) exec(ctx context.Context, op Op) Result {
	if !runIDRe.MatchString(op.Run) {
		return Result{Output: "invalid run"}
	}
	switch op.Kind {
	case "checkout":
		slog.Info("run starts", "run", op.Run)
		ws, err := New(filepath.Join(c.WorkDir, op.Run), c.Commands)
		if err != nil {
			return Result{Output: err.Error()}
		}
		if c.Timeout > 0 {
			ws.Timeout = c.Timeout
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(c.URL, "/")+op.Source, nil)
		if err != nil || !strings.HasPrefix(op.Source, "/api/v1/runner/runs/") {
			return Result{Output: "invalid source"}
		}
		req.Header.Set("Authorization", "Bearer "+c.Token)
		res, err := c.HTTP.Do(req)
		if err != nil {
			return Result{Output: err.Error()}
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			return Result{Output: fmt.Sprintf("source: HTTP %d", res.StatusCode)}
		}
		n, err := ws.Extract(res.Body)
		if err != nil {
			_ = ws.Remove()
			return Result{Output: "source: " + err.Error()}
		}
		c.mu.Lock()
		c.runs[op.Run] = ws
		c.mu.Unlock()
		cmds := "without commands"
		if c.Commands {
			cmds = "with commands"
		}
		return Result{OK: true, Output: fmt.Sprintf("%d files checked out (%s)", n, cmds)}
	case "tool":
		ws := c.workspace(op.Run)
		if ws == nil {
			return Result{Output: "no checkout for this run"}
		}
		out, ok := ws.Do(ctx, op.Tool, op.Input)
		return Result{OK: ok, Output: out}
	case "collect":
		ws := c.workspace(op.Run)
		if ws == nil {
			return Result{Output: "no checkout for this run"}
		}
		ch, err := ws.Changes()
		if err != nil {
			return Result{Output: err.Error()}
		}
		return Result{OK: true, Changes: ch, Output: fmt.Sprintf("%d changed files", len(ch))}
	case "cleanup":
		c.mu.Lock()
		ws := c.runs[op.Run]
		delete(c.runs, op.Run)
		c.mu.Unlock()
		if ws != nil {
			_ = ws.Remove()
		}
		slog.Info("run ended", "run", op.Run)
		return Result{OK: true}
	}
	return Result{Output: "unknown op " + op.Kind}
}

// ErrNoToken is returned when no runner token is configured.
var ErrNoToken = errors.New("no runner token: set PHOEDOX_RUNNER_TOKEN (Project settings → Code → Runners)")
