package core

import (
	"slices"
	"testing"
)

func TestZDRSuggestions(t *testing.T) {
	zdr := map[string]bool{"anthropic/claude-sonnet-5.6": true, "anthropic/claude-opus-5.5": true, "openai/gpt-x": true}
	got := zdrSuggestions(zdr, "anthropic/claude-opus-5.6")
	if !slices.Equal(got, []string{"anthropic/claude-opus-5.5", "anthropic/claude-sonnet-5.6"}) {
		t.Fatalf("suggestions = %v", got)
	}
	if zdrSuggestions(zdr, "no-maker") != nil {
		t.Fatal("a model without maker got suggestions")
	}
	if !isOpenRouter("https://openrouter.ai/api/v1") || isOpenRouter("https://api.anthropic.com") {
		t.Fatal("isOpenRouter")
	}
}
