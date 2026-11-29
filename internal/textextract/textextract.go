// Package textextract reads the text of documents people upload for
// imports: PDF (page by page), Word (.docx), OpenDocument text (.odt) and
// plain text. Plugins reach it through the host function text.extract.
package textextract

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/ledongthuc/pdf"
)

// MaxInput is the largest file read; MaxText the most text returned.
const (
	MaxInput = 20 << 20
	MaxText  = 4 << 20
)

// Result is a document's text; Pages is set for PDFs (one entry per page).
type Result struct {
	Format string   `json:"format"` // pdf | docx | odt | text
	Text   string   `json:"text"`
	Pages  []string `json:"pages,omitempty"`
	// Truncated: the text was longer than MaxText.
	Truncated bool `json:"truncated,omitempty"`
}

// ErrFormat means the file is none of the readable formats.
var ErrFormat = errors.New("only PDF, Word (.docx), OpenDocument (.odt) and plain text can be read")

// PDFTool reads PDF pages with an external tool (pdftotext); ok is false
// when it is not installed.
type PDFTool func(ctx context.Context, path string) (pages []string, ok bool, err error)

// Extract reads a document by its content (and the file name as a hint).
func Extract(ctx context.Context, data []byte, filename string, pdfTool PDFTool) (Result, error) {
	if len(data) > MaxInput {
		return Result{}, fmt.Errorf("the file is larger than %d MB", MaxInput>>20)
	}
	ext := strings.ToLower(filepath.Ext(filename))
	var r Result
	var err error
	switch {
	case bytes.HasPrefix(data, []byte("%PDF")):
		r, err = readPDF(ctx, data, pdfTool)
	case bytes.HasPrefix(data, []byte("PK\x03\x04")) && (ext == ".docx" || ext == ".odt" || ext == ""):
		r, err = readZipDoc(data)
	case utf8.Valid(data) && !bytes.ContainsRune(data, 0):
		r = Result{Format: "text", Text: string(data)}
	default:
		return Result{}, ErrFormat
	}
	if err != nil {
		return r, err
	}
	if len(r.Text) > MaxText {
		r.Text, r.Truncated = r.Text[:MaxText], true
	}
	return r, nil
}

func readPDF(ctx context.Context, data []byte, tool PDFTool) (r Result, err error) {
	r.Format = "pdf"
	if tool != nil {
		f, ferr := os.CreateTemp("", "phx-extract-*.pdf")
		if ferr == nil {
			defer os.Remove(f.Name())
			_, werr := f.Write(data)
			f.Close()
			if werr == nil {
				pages, ok, terr := tool(ctx, f.Name())
				if ok && terr == nil {
					r.Pages = pages
					r.Text = strings.Join(pages, "\n\n")
					return r, nil
				}
			}
		}
	}
	// Without the tool: the built-in reader (simpler layouts only).
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("the PDF cannot be read: %v", p)
		}
	}()
	rd, perr := pdf.NewReader(bytes.NewReader(data), int64(len(data)))
	if perr != nil {
		return r, fmt.Errorf("the PDF cannot be read: %v", perr)
	}
	size := 0
	for i := 1; i <= rd.NumPage() && size < MaxText; i++ {
		p := rd.Page(i)
		if p.V.IsNull() {
			r.Pages = append(r.Pages, "")
			continue
		}
		rows, rerr := p.GetTextByRow()
		if rerr != nil {
			r.Pages = append(r.Pages, "")
			continue
		}
		var b strings.Builder
		for _, row := range rows {
			for j, w := range row.Content {
				if j > 0 {
					b.WriteByte(' ')
				}
				b.WriteString(w.S)
			}
			b.WriteByte('\n')
		}
		r.Pages = append(r.Pages, b.String())
		size += b.Len()
	}
	r.Text = strings.Join(r.Pages, "\n\n")
	if strings.TrimSpace(r.Text) == "" {
		return r, errors.New("the PDF has no text layer (scanned pages need OCR)")
	}
	return r, nil
}

// readZipDoc reads the paragraphs of a .docx or .odt file.
func readZipDoc(data []byte) (Result, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return Result{}, ErrFormat
	}
	open := func(name string) (io.ReadCloser, bool) {
		for _, f := range zr.File {
			if f.Name == name {
				rc, err := f.Open()
				return rc, err == nil
			}
		}
		return nil, false
	}
	if rc, ok := open("word/document.xml"); ok {
		defer rc.Close()
		text, err := paragraphs(io.LimitReader(rc, 64<<20), "p", "t", "tab", "br")
		return Result{Format: "docx", Text: text}, err
	}
	if rc, ok := open("content.xml"); ok {
		defer rc.Close()
		text, err := paragraphs(io.LimitReader(rc, 64<<20), "p", "", "tab", "line-break")
		return Result{Format: "odt", Text: text}, err
	}
	return Result{}, ErrFormat
}

// paragraphs collects text by paragraph element (local names; textEl ""
// means all character data inside a paragraph; headings count as
// paragraphs too).
func paragraphs(r io.Reader, paraEl, textEl, tabEl, breakEl string) (string, error) {
	d := xml.NewDecoder(r)
	var b strings.Builder
	inText := 0
	inPara := 0
	for {
		tok, err := d.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return b.String(), fmt.Errorf("the document cannot be read: %v", err)
		}
		switch t := tok.(type) {
		case xml.StartElement:
			switch t.Name.Local {
			case paraEl, "h":
				inPara++
			case tabEl:
				b.WriteByte('\t')
			case breakEl:
				b.WriteByte('\n')
			}
			if textEl != "" && t.Name.Local == textEl {
				inText++
			}
		case xml.EndElement:
			switch t.Name.Local {
			case paraEl, "h":
				inPara--
				b.WriteByte('\n')
			}
			if textEl != "" && t.Name.Local == textEl {
				inText--
			}
		case xml.CharData:
			if inPara > 0 && (textEl == "" || inText > 0) {
				b.Write(t)
			}
		}
		if b.Len() > MaxText {
			break
		}
	}
	return b.String(), nil
}
