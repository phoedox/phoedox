// Package web embeds the built frontend (web/dist) into the server binary.
package web

import (
	"embed"
	"io/fs"
	"strings"
)

//go:embed all:dist
var dist embed.FS

// ProtoPlayer plays whiteboard prototypes (player/proto-player.js): the
// web app bundles it, the server puts it into share pages and exports.
//
//go:embed player/proto-player.js
var ProtoPlayer string

// Tokens are the design tokens (colours of both themes), read by server-side
// drawings such as whiteboard pictures so they use the app's colours.
//
//go:embed src/styles/tokens.css
var Tokens string

// MCP App view (ADR-0133): one page that AI chats with MCP Apps show for
// boards, pages, decisions, apps and the graph; styles and script are put
// into it here, so it loads nothing from outside.
//
//go:embed mcpapp/view.html
var mcpViewHTML string

//go:embed mcpapp/view.css
var mcpViewCSS string

//go:embed mcpapp/view.js
var mcpViewJS string

// MCPView returns the view page with the design tokens, styles and script inlined.
func MCPView() string {
	r := strings.NewReplacer("/*TOKENS*/", fontless(Tokens), "/*CSS*/", mcpViewCSS, "/*JS*/", mcpViewJS)
	return r.Replace(mcpViewHTML)
}

// fontless drops the @font-face rules (the view loads no fonts; it falls
// back to the system font).
func fontless(css string) string {
	var b strings.Builder
	for _, line := range strings.Split(css, "\n") {
		if !strings.HasPrefix(strings.TrimSpace(line), "@font-face") {
			b.WriteString(line)
			b.WriteByte('\n')
		}
	}
	return b.String()
}

// Dist returns the built frontend, or nil if it has not been built yet.
func Dist() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		return nil
	}
	if _, err := fs.Stat(sub, "index.html"); err != nil {
		return nil
	}
	return sub
}
