package server

import (
	"net/http"
	"strings"
)

// OAuth apps on the REST API (ADR-0103) are tools that manage their work
// with the rights of an API token: projects, their content and settings
// such as webhooks. They never reach the account, tokens, administration,
// people and sharing, secrets or actions on machines. Routes are allowed by
// name, so new routes stay closed to them until they are added here.

// oauthProjectAreas are the parts of /projects/{p}/… an OAuth app may use.
var oauthProjectAreas = map[string]bool{
	"documents": true, "whiteboards": true, "boards": true, "tasks": true, "time": true,
	"entities": true, "entities-merge": true, "edges": true, "kinds": true, "model": true,
	"files": true, "uploads": true, "comments": true, "suggestions": true, "history": true,
	"folders": true, "find": true, "query": true, "queries": true, "graph": true, "glossary": true,
	"events": true, "live": true, "instructions": true, "skills": true, "validate-blocks": true,
	"code": true, "handoffs": true, "runs": true, "apps": true, "snapshots": true,
	"checks": true, "calendar": true, "calendars": true,
	"decisions": true, "drafts": true, "changes": true, "dbschema": true, "duplicates": true,
	"links": true, "gaps": true, "readings": true, "locations": true, "maintenance": true,
	"plugin-blocks": true, "plugin-doc-types": true, "category-names": true, "app-templates": true,
	"graph-views": true, "discovered": true, "topology": true, "ipam": true, "feedback": true,
	"webhooks": true, "image": true, "trash": true, "favorites": true, "import": true, "order": true,
}

// oauthAllowed reports whether an OAuth app may call this REST route.
func oauthAllowed(method, path string) bool {
	path = strings.TrimSuffix(strings.TrimPrefix(path, "/api/v1"), "/")
	get := method == http.MethodGet || method == http.MethodHead
	switch path {
	case "/projects":
		return get || method == http.MethodPost
	case "/me", "/me/tasks", "/me/notifications", "/search", "/templates", "/orgs":
		return get
	}
	if strings.HasPrefix(path, "/files/") {
		return get
	}
	if path == "/uploads" || strings.HasPrefix(path, "/uploads/") {
		return true
	}
	rest, ok := strings.CutPrefix(path, "/projects/")
	if !ok {
		return false
	}
	_, sub, found := strings.Cut(rest, "/")
	if !found || sub == "" {
		return get || method == http.MethodPatch // the project itself: read and change, never delete
	}
	area, _, _ := strings.Cut(sub, "/")
	return oauthProjectAreas[area]
}
