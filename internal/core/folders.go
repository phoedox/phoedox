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
	if order, changed := dropFolderOrder(p.FolderOrder, path); changed {
		_ = s.DB.SetFolderOrder(ctx, p.ID, order)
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

// OrderItem is a page or a sub-folder in the order of a folder.
type OrderItem struct {
	Doc    string `json:"doc,omitempty"`    // page id or slug
	Folder string `json:"folder,omitempty"` // path of a direct sub-folder
}

// maxOrderItems limits one folder's order.
const maxOrderItems = 2000

// OrderFolder sets the order of a folder's pages and sub-folders in one
// list (editors): the sidebar mixes them by position. Folders keep their
// positions in the project's folder order, pages in their own position.
func (s *Service) OrderFolder(ctx context.Context, a Actor, ref, parent string, items []OrderItem) (store.Project, error) {
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return p, err
	}
	parent = cleanCategory(parent)
	if len(items) > maxOrderItems {
		return p, invalid("validation.order_items", map[string]any{"max": maxOrderItems}, "at most %d items", maxOrderItems)
	}
	docs, err := s.DB.ListDocuments(ctx, p.ID, store.DocFilter{Category: parent})
	if err != nil {
		return p, err
	}
	byRef := map[string]store.Document{}
	for _, d := range docs {
		if cleanCategory(d.Category) != parent || d.ParentID != "" || d.Type == store.DocADR {
			continue
		}
		byRef[d.ID], byRef[d.Slug] = d, d
	}
	positions := map[string]int{}
	order := map[string]int{}
	for k, v := range p.FolderOrder {
		order[k] = v
	}
	seen := map[string]bool{}
	for i, it := range items {
		switch {
		case it.Doc != "" && it.Folder == "":
			d, ok := byRef[it.Doc]
			if !ok {
				return p, invalid("validation.order_doc", map[string]any{"doc": it.Doc}, "%s is not a page of this folder", it.Doc)
			}
			if seen["d:"+d.ID] {
				return p, invalid("validation.order_twice", nil, "an item is listed twice")
			}
			seen["d:"+d.ID] = true
			if d.Position != i+1 {
				positions[d.ID] = i + 1
			}
		case it.Folder != "" && it.Doc == "":
			f := cleanCategory(it.Folder)
			rest, ok := strings.CutPrefix(f, parent+"/")
			if parent == "" {
				rest, ok = f, f != ""
			}
			if !ok || rest == "" || strings.Contains(rest, "/") {
				return p, invalid("validation.order_folder", map[string]any{"folder": it.Folder}, "%s is not a sub-folder of this folder", it.Folder)
			}
			if seen["f:"+f] {
				return p, invalid("validation.order_twice", nil, "an item is listed twice")
			}
			seen["f:"+f] = true
			order[f] = i + 1
		default:
			return p, invalid("validation.order_item", nil, "each item names either a page or a folder")
		}
	}
	if len(positions) > 0 {
		if err := s.DB.SetPositions(ctx, p.ID, positions); err != nil {
			return p, err
		}
	}
	if err := s.DB.SetFolderOrder(ctx, p.ID, order); err != nil {
		return p, err
	}
	p.FolderOrder = order
	s.event(ctx, a, "document.reorder", p.ID, map[string]any{"category": parent, "count": len(items)})
	return p, nil
}

// parentOf is the parent folder of a folder path ("" for top-level folders).
func parentOf(path string) string {
	if i := strings.LastIndex(path, "/"); i >= 0 {
		return path[:i]
	}
	return ""
}

// dropFolderOrder forgets the positions of a deleted folder and its sub-folders.
func dropFolderOrder(order map[string]int, path string) (map[string]int, bool) {
	out := map[string]int{}
	for k, v := range order {
		if k != path && !strings.HasPrefix(k, path+"/") {
			out[k] = v
		}
	}
	return out, len(out) != len(order)
}

// moveFolderOrder follows a renamed or moved folder: a rename in place
// keeps the folder's position, a move to another parent starts without
// one; sub-folders keep theirs. It reports whether anything changed.
func moveFolderOrder(order map[string]int, from, to string) (map[string]int, bool) {
	out := map[string]int{}
	changed := false
	for k, v := range order {
		switch {
		case k == from:
			changed = true
			if parentOf(from) == parentOf(to) {
				out[to] = v
			}
		case strings.HasPrefix(k, from+"/"):
			out[to+k[len(from):]], changed = v, true
		default:
			out[k] = v
		}
	}
	return out, changed
}
