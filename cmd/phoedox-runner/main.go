// Command phoedox-runner runs the tools of coding agents that Phoedox runs
// for a hand-off (ADR-0094). It connects outbound to the instance with the
// project's runner token, works in throw-away folders and never sees AI
// keys or repository tokens. Run it in a container or VM: the agent may
// run shell commands there (tests, builds) unless --no-commands is set.
package main

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/phoedox/phoedox/internal/runner"
)

// Version is set at build time.
var Version = "dev"

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func main() {
	url := flag.String("url", env("PHOEDOX_URL", ""), "address of the Phoedox instance (PHOEDOX_URL)")
	work := flag.String("work", env("PHOEDOX_RUNNER_WORK", filepath.Join(os.TempDir(), "phoedox-runner")), "folder for the runs' workspaces")
	noCommands := flag.Bool("no-commands", env("PHOEDOX_RUNNER_COMMANDS", "true") == "false", "do not let the agent run shell commands in the workspace (PHOEDOX_RUNNER_COMMANDS=false)")
	timeout := flag.Duration("command-timeout", 5*time.Minute, "time limit of one command")
	version := flag.Bool("version", false, "print the version")
	flag.Parse()
	if *version {
		fmt.Println(Version)
		return
	}
	token := os.Getenv("PHOEDOX_RUNNER_TOKEN")
	if token == "" {
		fmt.Fprintln(os.Stderr, runner.ErrNoToken)
		os.Exit(2)
	}
	if *url == "" {
		fmt.Fprintln(os.Stderr, "no instance: set --url or PHOEDOX_URL")
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	c := &runner.Client{URL: *url, Token: token, WorkDir: *work, Commands: !*noCommands, Timeout: *timeout, Version: Version}
	slog.Info("phoedox-runner started", "url", *url, "work", *work, "commands", !*noCommands, "version", Version)
	if err := c.Run(ctx); err != nil && ctx.Err() == nil {
		slog.Error("runner stopped", "err", err)
		os.Exit(1)
	}
}
