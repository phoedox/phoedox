package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/phoedox/phoedox/db"
)

// Tests open hundreds of fresh SQLite databases; running all migrations
// for each costs about half a second. In test binaries only, a new SQLite
// file starts as a copy of a migrated template instead. The template
// lives in the temp directory under a hash of the migrations, so it is
// made once and reused by every package and run until a migration
// changes. Servers and the CLI always migrate as before.

var (
	templateOnce sync.Once
	templatePath string
)

// fromTemplate copies the migrated template to path when this is a test
// binary and path is a new plain SQLite file; it reports whether it did.
func fromTemplate(ctx context.Context, path string) bool {
	if !testing.Testing() || os.Getenv("PHOEDOX_TEST_NO_TEMPLATE") != "" {
		return false
	}
	if path == "" || strings.ContainsAny(path, "?:") {
		return false
	}
	if _, err := os.Stat(path); err == nil {
		return false
	}
	templateOnce.Do(func() { templatePath = makeTemplate(ctx) })
	if templatePath == "" {
		return false
	}
	return copyFile(templatePath, path) == nil
}

// makeTemplate returns the template for the current migrations, making it
// if needed; "" when that fails (tests then migrate as usual).
func makeTemplate(ctx context.Context) string {
	h := sha256.New()
	err := fs.WalkDir(db.Migrations, "migrations/sqlite", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := fs.ReadFile(db.Migrations, p)
		h.Write([]byte(p))
		h.Write(b)
		return err
	})
	if err != nil {
		return ""
	}
	path := filepath.Join(os.TempDir(), "phoedox-test-"+hex.EncodeToString(h.Sum(nil))[:16]+".db")
	if _, err := os.Stat(path); err == nil {
		return path
	}
	// Several test binaries may make it at once: each builds its own file
	// and renames it into place.
	tmp, err := os.MkdirTemp("", "phoedox-template-")
	if err != nil {
		return ""
	}
	defer os.RemoveAll(tmp)
	file := filepath.Join(tmp, "t.db")
	d, err := openUpTo(ctx, SQLite, file, 0, func(o *options) { o.noTemplate = true })
	if err != nil {
		return ""
	}
	// Fold the write-ahead log into the file, so one file is the whole database.
	_, _ = d.SQL.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)")
	if d.Close() != nil {
		return ""
	}
	if err := os.Rename(file, path); err != nil {
		if copyFile(file, path+".part") != nil || os.Rename(path+".part", path) != nil {
			return ""
		}
	}
	return path
}

func copyFile(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(to)
		return err
	}
	return out.Close()
}
