package ai

import (
	"errors"
	"testing"
)

func TestPrivacyRule(t *testing.T) {
	zdr := &APIError{Status: 404, Err: errors.New(`POST /chat/completions: 404 {"error":{"message":"0 endpoints out of 5 requested are available matching your guardrail restrictions and data policy."}}`)}
	if !zdr.PrivacyRule() {
		t.Fatal("OpenRouter guardrail answer not recognised")
	}
	if (&APIError{Status: 404, Err: errors.New("model not found")}).PrivacyRule() {
		t.Fatal("plain 404 taken for a privacy rule")
	}
	if (&APIError{Status: 500, Err: errors.New("guardrail")}).PrivacyRule() {
		t.Fatal("server error taken for a privacy rule")
	}
}
