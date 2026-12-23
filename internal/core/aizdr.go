package core

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/phoedox/phoedox/internal/ai"
)

// openRouterZDR is OpenRouter's public list of endpoints with zero data
// retention (no key needed).
var openRouterZDR = "https://openrouter.ai/api/v1/endpoints/zdr"

// modelChecks keeps check results for a while, so opening the settings
// again sends no new test request.
var modelChecks struct {
	sync.Mutex
	at  map[string]time.Time
	out map[string]ModelCheck
}

var zdrCache struct {
	sync.Mutex
	at     time.Time
	models map[string]bool
}

// fetchZDRModels loads the models that have at least one ZDR endpoint at
// OpenRouter (cached like the model list).
func fetchZDRModels(ctx context.Context) (map[string]bool, error) {
	zdrCache.Lock()
	defer zdrCache.Unlock()
	if zdrCache.models != nil && time.Since(zdrCache.at) < openRouterTTL {
		return zdrCache.models, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, openRouterZDR, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("openrouter zdr: %s", res.Status)
	}
	var body struct {
		Data []struct {
			ModelID string `json:"model_id"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 32<<20)).Decode(&body); err != nil {
		return nil, err
	}
	models := map[string]bool{}
	for _, e := range body.Data {
		if e.ModelID != "" {
			models[e.ModelID] = true
		}
	}
	zdrCache.at, zdrCache.models = time.Now(), models
	return models, nil
}

// ModelCheck tells whether a model can be used under the provider's data
// rules. Blocked: the provider refused a test request because of them;
// Alternatives are models of the same provider with ZDR endpoints.
type ModelCheck struct {
	Model        string   `json:"model"`
	Checked      bool     `json:"checked"` // false: not an OpenRouter model, nothing to check
	ZDR          bool     `json:"zdr"`
	Blocked      bool     `json:"blocked"`
	Alternatives []string `json:"alternatives,omitempty"`
	// Suggestions are models of the same maker with ZDR endpoints that are
	// not set up yet (to add under the provider's models).
	Suggestions []string `json:"suggestions,omitempty"`
}

// ModelCheckInput names the model to check ("provider/model").
type ModelCheckInput struct {
	Model string `json:"model"`
}

func isOpenRouter(baseURL string) bool {
	return strings.Contains(strings.ToLower(baseURL), "openrouter.ai")
}

// CheckAIModel checks a model before it becomes a default (instance: org ""
// and system admins; organization: its admins). For OpenRouter it looks the
// model up in the ZDR list; without a ZDR endpoint it sends a one-token test
// request to learn whether a guardrail refuses it.
func (s *Service) CheckAIModel(ctx context.Context, a Actor, orgRef, ref string) (ModelCheck, error) {
	owner, err := s.providerOwner(ctx, a, orgRef)
	if err != nil {
		return ModelCheck{}, err
	}
	ms := s.instanceModels(ctx)
	if owner != "" {
		ms = append(s.orgModels(ctx, owner), ms...)
	}
	i := slices.IndexFunc(ms, func(m ChatModel) bool { return m.Ref == ref })
	if i < 0 {
		return ModelCheck{}, invalid("validation.ai_model_unknown", nil, "unknown model %q", ref)
	}
	m := ms[i]
	out := ModelCheck{Model: m.Ref}
	if !isOpenRouter(m.source.BaseURL) {
		return out, nil
	}
	zdr, err := fetchZDRModels(ctx)
	if err != nil {
		return out, nil // the list is not reachable: no warning
	}
	out.Checked = true
	if zdr[m.Model] {
		out.ZDR = true
		return out, nil
	}
	key := m.ProviderID + "\x00" + m.Model
	modelChecks.Lock()
	if at, ok := modelChecks.at[key]; ok && time.Since(at) < openRouterTTL {
		c := modelChecks.out[key]
		modelChecks.Unlock()
		return c, nil
	}
	modelChecks.Unlock()
	client, err := s.aiClient(m.source)
	if err != nil {
		return out, err
	}
	turn, err := client.Stream(ctx, ai.Request{Model: m.Model, MaxTokens: 1, History: []ai.Message{{Raw: ai.UserMessage("ok", nil)}}}, func(ai.Event) {})
	var apiErr *ai.APIError
	if err != nil && errors.As(err, &apiErr) && apiErr.PrivacyRule() {
		out.Blocked = true
		for _, x := range ms {
			if x.ProviderID == m.ProviderID && zdr[x.Model] {
				out.Alternatives = append(out.Alternatives, x.Ref)
			}
		}
		if len(out.Alternatives) == 0 {
			out.Suggestions = zdrSuggestions(zdr, m.Model)
		}
	} else if err == nil {
		s.RecordAIUsage(ctx, a, ChatStatus{}, "model-check", m, turn.Usage)
	}
	s.event(ctx, a, "ai.model_check", m.Ref, map[string]any{"blocked": out.Blocked, "zdr": out.ZDR})
	modelChecks.Lock()
	if modelChecks.at == nil {
		modelChecks.at, modelChecks.out = map[string]time.Time{}, map[string]ModelCheck{}
	}
	modelChecks.at[key], modelChecks.out[key] = time.Now(), out
	modelChecks.Unlock()
	return out, nil
}

// zdrSuggestions lists up to five ZDR models of the same maker
// ("anthropic/…"), newest names last as sorted.
func zdrSuggestions(zdr map[string]bool, model string) []string {
	maker, _, ok := strings.Cut(model, "/")
	if !ok {
		return nil
	}
	var out []string
	for id := range zdr {
		if strings.HasPrefix(id, maker+"/") {
			out = append(out, id)
		}
	}
	slices.Sort(out)
	if len(out) > 5 {
		out = out[len(out)-5:]
	}
	return out
}
