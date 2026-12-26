package core

import (
	"bytes"
	"context"
	"errors"
	"path/filepath"
	"testing"

	"github.com/phoedox/phoedox/internal/blob"
	"github.com/phoedox/phoedox/internal/store"
)

func TestProjectMaxFile(t *testing.T) {
	ctx := context.Background()
	s, owner, editor, _ := setup(t)
	dir := t.TempDir()
	s.Blobs = blob.Local{Dir: filepath.Join(dir, "files")}
	s.TempDir = filepath.Join(dir, "tmp")
	s.MaxUpload = 1 << 20
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Apps"})
	_ = s.SetMember(ctx, owner, p.Slug, editor.User.Email, store.RoleEditor)
	admin := Actor{User: store.User{ID: "adm", IsAdmin: true}, Via: "web"}
	if _, err := s.UpdateSettings(ctx, admin, SettingsPatch{MaxFileCeilingMB: new(3)}); err != nil {
		t.Fatal(err)
	}
	apk := make([]byte, 2<<20)

	// Without a project setting the instance default applies.
	if _, err := s.UploadFile(ctx, owner, p.Slug, FileInput{Name: "game.apk"}, bytes.NewReader(apk)); invalidKey(err) != "validation.file_too_large" {
		t.Fatalf("default limit: %v", err)
	}
	if _, err := s.StartUpload(ctx, owner, p.Slug, int64(len(apk)), UploadMeta{Name: "game.apk"}); invalidKey(err) != "validation.file_too_large" {
		t.Fatalf("tus default limit: %v", err)
	}
	// Owners only, never AI clients, at most the ceiling.
	if _, err := s.SetProjectMaxFile(ctx, editor, p.Slug, 3); err == nil {
		t.Fatal("editors must not set the largest file")
	}
	if _, err := s.SetProjectMaxFile(ctx, Actor{User: owner.User, Via: "mcp", TokenID: "t"}, p.Slug, 3); !errors.Is(err, ErrForbidden) {
		t.Fatalf("ai: %v", err)
	}
	if _, err := s.SetProjectMaxFile(ctx, owner, p.Slug, 4); invalidKey(err) != "validation.max_file_above" {
		t.Fatalf("above ceiling: %v", err)
	}
	st, err := s.SetProjectMaxFile(ctx, owner, p.Slug, 3)
	if err != nil || st.FileMB != 3 || st.ProjectFileMB != 3 || st.DefaultFileMB != 1 || st.FileCeilingMB != 3 {
		t.Fatalf("set: %v %+v", err, st)
	}
	if _, err := s.UploadFile(ctx, editor, p.Slug, FileInput{Name: "game.apk"}, bytes.NewReader(apk)); err != nil {
		t.Fatalf("upload within the project's limit: %v", err)
	}
	if _, err := s.StartUpload(ctx, editor, p.Slug, int64(len(apk)), UploadMeta{Name: "game2.apk"}); err != nil {
		t.Fatalf("tus within the project's limit: %v", err)
	}
	// A lower ceiling later caps the project's setting.
	if _, err := s.UpdateSettings(ctx, admin, SettingsPatch{MaxFileCeilingMB: new(2)}); err != nil {
		t.Fatal(err)
	}
	if st, _ := s.ProjectStorage(ctx, owner, p.Slug); st.FileMB != 2 || st.ProjectFileMB != 3 {
		t.Fatalf("capped: %+v", st)
	}
	// The ceiling never drops below the instance default.
	if _, err := s.UpdateSettings(ctx, admin, SettingsPatch{MaxFileCeilingMB: new(0)}); invalidKey(err) != "validation.max_file_ceiling" {
		t.Fatalf("ceiling 0: %v", err)
	}
	if got := s.UploadCeiling(ctx); got != 2<<20 {
		t.Fatalf("ceiling: %d", got)
	}
}
