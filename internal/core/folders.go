package core

import (
	"context"
	"slices"
	"strings"

	"github.com/phoedox/phoedox/internal/store"
)

// Folders are category paths. A folder with pages exists through its pages;
// a folder created without pages is kept in the project's folder list so it
// shows in the sidebar until it is filled or deleted.

// maxFolders limits the empty folders a project keeps.
const maxFolders = 500

// AddFolder creates an empty folder (a category path) in a project.
func (s *Service) AddFolder(ctx context.Context, a Actor, ref, path string) (store.Project, error) {
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return p, err
	}
	path = cleanCategory(path)
	if path == "" {
		return p, invalid("validation.category_required", nil, "a folder needs a name")
	}
	for _, part := range strings.Split(path, "/") {
		if len([]rune(part)) > 80 {
			return p, invalid("validation.category_name", nil, "a folder name has up to 80 characters and no /")
		}
	}
	if slices.Contains(p.Folders, path) {
		return p, nil
	}
	if len(p.Folders) >= maxFolders {
		return p, invalid("validation.too_many_folders", map[string]any{"max": maxFolders}, "a project keeps at most %d empty folders", maxFolders)
	}
	folders := append(slices.Clone(p.Folders), path)
	slices.Sort(folders)
	if err := s.DB.SetFolders(ctx, p.ID, folders); err != nil {
		return p, err
	}
	p.Folders = folders
	s.event(ctx, a, "project.folder_added", p.ID, map[string]string{"folder": path})
	return p, nil
}

// RemoveFolder deletes an empty folder and its empty sub-folders from the
// folder list. Pages are never touched: a folder that still has pages stays
// visible through them.
func (s *Service) RemoveFolder(ctx context.Context, a Actor, ref, path string) (store.Project, error) {
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return p, err
	}
	path = cleanCategory(path)
	folders := slices.DeleteFunc(slices.Clone(p.Folders), func(f string) bool { return f == path || strings.HasPrefix(f, path+"/") })
	if len(folders) == len(p.Folders) {
		return p, nil
	}
	if err := s.DB.SetFolders(ctx, p.ID, folders); err != nil {
		return p, err
	}
	p.Folders = folders
	s.event(ctx, a, "project.folder_removed", p.ID, map[string]string{"folder": path})
	return p, nil
}

// movePaths renames a folder and its sub-folders in a list of paths.
func movePaths(list []string, from, to string) ([]string, bool) {
	out := make([]string, 0, len(list))
	changed := false
	for _, f := range list {
		switch {
		case f == from:
			f, changed = to, true
		case strings.HasPrefix(f, from+"/"):
			f, changed = to+f[len(from):], true
		}
		if !slices.Contains(out, f) {
			out = append(out, f)
		}
	}
	slices.Sort(out)
	return out, changed
}
