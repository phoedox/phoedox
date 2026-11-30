package core

import (
	"bytes"
	"context"
	"log/slog"
	"os"
	"path"
	"strings"

	"github.com/phoedox/phoedox/internal/store"
)

// planImagePixels is the size of a PDF page rendered as plan background.
const planImagePixels = 4096

// PlanImage turns an uploaded PDF into a PNG for a floor plan background
// (the first page; editors). Images are returned as they are.
func (s *Service) PlanImage(ctx context.Context, a Actor, ref, id string) (store.File, error) {
	f, err := s.fileIn(ctx, a, ref, id, store.RoleEditor)
	if err != nil {
		return f, err
	}
	if strings.HasPrefix(f.Mime, "image/") {
		return f, nil
	}
	if f.Mime != "application/pdf" {
		return f, invalid("validation.plan_image", nil, "the background must be an image or a PDF")
	}
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return f, err
	}
	src, err := s.blobToTemp(ctx, f.SHA256)
	if err != nil {
		return f, err
	}
	defer os.Remove(src)
	png, err := s.Preview.PDFPage(ctx, src, planImagePixels)
	if err != nil {
		slog.Warn("plan image", "file", f.ID, "err", err)
		return f, invalid("validation.plan_pdf", nil, "the PDF could not be turned into an image on this server")
	}
	sp, err := s.spool(bytes.NewReader(png))
	if err != nil {
		return f, err
	}
	defer os.Remove(sp.path)
	return s.ingest(ctx, a, p, sp, cleanName(strings.TrimSuffix(f.Name, path.Ext(f.Name))+".png"), f.DocumentID, f.EntityID, nil)
}
