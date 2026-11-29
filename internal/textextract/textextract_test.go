package textextract

import (
	"archive/zip"
	"bytes"
	"context"
	"strings"
	"testing"

	"github.com/phoedox/phoedox/internal/pdftext"
)

func zipOf(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	w := zip.NewWriter(&buf)
	for name, body := range files {
		f, err := w.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = f.Write([]byte(body))
	}
	_ = w.Close()
	return buf.Bytes()
}

func TestExtract(t *testing.T) {
	ctx := context.Background()
	docx := zipOf(t, map[string]string{"word/document.xml": `<w:document xmlns:w="x"><w:body>
		<w:p><w:r><w:t>§ 3 Pflichten</w:t></w:r></w:p>
		<w:p><w:r><w:t xml:space="preserve">(1) Der Betreiber </w:t></w:r><w:r><w:t>muss protokollieren.</w:t></w:r></w:p></w:body></w:document>`})
	r, err := Extract(ctx, docx, "VO.docx", nil)
	if err != nil || r.Format != "docx" || r.Text != "§ 3 Pflichten\n(1) Der Betreiber muss protokollieren.\n" {
		t.Fatalf("docx: %v %q", err, r.Text)
	}
	odt := zipOf(t, map[string]string{"content.xml": `<office:document-content xmlns:office="o" xmlns:text="t"><office:body><office:text>
		<text:h>1 Scope</text:h><text:p>The system <text:span>shall</text:span> log.</text:p></office:text></office:body></office:document-content>`})
	if r, err := Extract(ctx, odt, "x.odt", nil); err != nil || r.Format != "odt" || !strings.Contains(r.Text, "1 Scope\nThe system shall log.") {
		t.Fatalf("odt: %v %q", err, r.Text)
	}
	if r, err := Extract(ctx, []byte("REQ-1;Log in\n"), "list.csv", nil); err != nil || r.Format != "text" {
		t.Fatalf("text: %v %+v", err, r)
	}
	if _, err := Extract(ctx, []byte{0, 1, 2, 0xff}, "x.bin", nil); err != ErrFormat {
		t.Fatalf("binary: %v", err)
	}
	// PDFs: with the tool page by page, without it the built-in reader.
	pdfData := pdftext.Render("# Policy\n\nEvery account must use two factors.", "Policy", "")
	tool := func(context.Context, string) ([]string, bool, error) {
		return []string{"page one", "page two"}, true, nil
	}
	if r, err := Extract(ctx, pdfData, "p.pdf", tool); err != nil || len(r.Pages) != 2 || r.Text != "page one\n\npage two" {
		t.Fatalf("pdf tool: %v %+v", err, r)
	}
	r, err = Extract(ctx, pdfData, "p.pdf", nil)
	if err != nil || r.Format != "pdf" || len(r.Pages) == 0 || !strings.Contains(strings.Join(strings.Fields(r.Text), " "), "two factors") {
		t.Fatalf("pdf built in: %v %q", err, r.Text)
	}
	if _, err := Extract(ctx, []byte("%PDF-1.4 broken"), "b.pdf", nil); err == nil {
		t.Fatal("broken PDF")
	}
}
