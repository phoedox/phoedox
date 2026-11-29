package core

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/phoedox/phoedox/internal/ai"
	"github.com/phoedox/phoedox/internal/store"
)

func TestLoadAIPrices(t *testing.T) {
	ctx := context.Background()
	s, owner, _, _ := setup(t)
	admin := Actor{User: store.User{ID: owner.User.ID, Name: "Admin", IsAdmin: true}, Via: "web"}
	opus := ai.PriceOf("claude-opus-5-5", nil)
	models := []store.AIModel{
		{ID: "claude-opus-5-5", Input: 1, Output: 2, ChargePercent: fptr(20)},
		{ID: "claude-haiku-5-5-20261001"},
		{ID: "my-local-model"},
	}
	if _, err := s.LoadAIPrices(ctx, owner, "", PriceLoadInput{Source: PriceSourcePhoedox, Models: models}); err != ErrForbidden {
		t.Fatalf("only system admins: %v", err)
	}
	if _, err := s.LoadAIPrices(ctx, admin, "", PriceLoadInput{Source: "moon"}); invalidKey(err) != "validation.ai_price_source" {
		t.Fatalf("source: %v", err)
	}

	// The Phoedox list: changed prices with old → new, dated ids match, unknown models listed.
	got, err := s.LoadAIPrices(ctx, admin, "", PriceLoadInput{Source: PriceSourcePhoedox, Models: models})
	if err != nil {
		t.Fatal(err)
	}
	if got.Updated == "" || len(got.Changes) != 2 || !slices.Equal(got.Unknown, []string{"my-local-model"}) {
		t.Fatalf("phoedox: %+v", got)
	}
	c := got.Changes[0]
	if c.Model != "claude-opus-5-5" || c.Old == nil || c.Old.Input != 1 || !c.Price.Equal(opus) {
		t.Fatalf("opus change: %+v", c)
	}
	if h := got.Changes[1]; h.Match != "claude-haiku-5-5" || len(h.Price.Tiers) == 0 {
		t.Fatalf("haiku change with tiers: %+v", h)
	}
	// Models whose prices match are counted, not proposed.
	models[0].SetCost(opus)
	got, _ = s.LoadAIPrices(ctx, admin, "", PriceLoadInput{Source: PriceSourcePhoedox, Models: models[:1]})
	if got.Same != 1 || len(got.Changes) != 0 {
		t.Fatalf("same: %+v", got)
	}

	// OpenRouter (a fake list).
	or := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"data":[{"id":"anthropic/claude-opus-5.5","name":"Anthropic: Claude Opus 5.5","pricing":{"prompt":"0.000005","completion":"0.000025","input_cache_write_1h":"0.00001"}}]}`))
	}))
	defer or.Close()
	old := openRouterModels
	openRouterModels = or.URL
	openRouterCache.list = nil
	defer func() { openRouterModels, openRouterCache.list = old, nil }()
	got, err = s.LoadAIPrices(ctx, admin, "", PriceLoadInput{Source: PriceSourceOpenRouter, Models: models[:1]})
	if err != nil || len(got.Changes) != 1 || got.Changes[0].Price.Input != 5 || got.Changes[0].Price.CacheWrite1h != 10 || got.Changes[0].Match != "anthropic/claude-opus-5.5" {
		t.Fatalf("openrouter: %v %+v", err, got)
	}

	// The provider's own model list: new models with a known price are proposed.
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"data": []map[string]string{{"id": "gpt-5.5"}, {"id": "claude-opus-5-5"}, {"id": "whisper-x"}}})
	}))
	defer api.Close()
	prov, err := s.SaveAIProvider(ctx, admin, "", "", AIProviderInput{Name: "Gateway", Kind: ai.KindOpenAI, BaseURL: api.URL, Models: models[:1]})
	if err != nil {
		t.Fatal(err)
	}
	got, err = s.LoadAIPrices(ctx, admin, "", PriceLoadInput{Source: PriceSourceProvider, Provider: prov.ID, Models: models[:1]})
	if err != nil {
		t.Fatal(err)
	}
	if got.Same != 1 || len(got.Changes) != 1 || !got.Changes[0].New || got.Changes[0].Model != "gpt-5.5" || !slices.Equal(got.NoPrice, []string{"whisper-x"}) {
		t.Fatalf("provider: %+v", got)
	}
}

func TestProviderTiersValidation(t *testing.T) {
	ctx := context.Background()
	s, owner, _, _ := setup(t)
	admin := Actor{User: store.User{ID: owner.User.ID, Name: "Admin", IsAdmin: true}, Via: "web"}
	in := AIProviderInput{Name: "A", Kind: ai.KindAnthropic, Models: []store.AIModel{{ID: "m", Input: 1, Output: 5,
		Tiers: []store.AIPriceTier{{MinInput: 100_000, Input: 2, Output: 10}, {MinInput: 100_000, Input: 3}}}}}
	if _, err := s.SaveAIProvider(ctx, admin, "", "", in); invalidKey(err) != "validation.ai_model_tier" {
		t.Fatalf("same tier twice: %v", err)
	}
	in.Models[0].Tiers = in.Models[0].Tiers[:1]
	in.Models[0].ChargePercent = fptr(10)
	p, err := s.SaveAIProvider(ctx, admin, "", "", in)
	if err != nil || len(p.Models[0].Tiers) != 1 {
		t.Fatalf("save: %v %+v", err, p.Models)
	}
	// The chat model charges the markup on the tier too.
	for _, m := range s.instanceModels(ctx) {
		if m.Model == "m" {
			long := ai.Usage{Input: 200_000}
			if ai.CostMicros(long, m.charge) != 440_000 || ai.CostMicros(long, m.cost) != 400_000 {
				t.Fatalf("tier charge: %d / %d", ai.CostMicros(long, m.charge), ai.CostMicros(long, m.cost))
			}
			return
		}
	}
	t.Fatal("model m missing")
}

func fptr(v float64) *float64 { return &v }

func TestChatModelLevelsAndHiddenPrices(t *testing.T) {
	ctx := context.Background()
	s, owner, _, _ := setup(t)
	admin := Actor{User: store.User{ID: "sys", Name: "Sys", IsAdmin: true}, Via: "web"}
	for want, p := range map[string]store.AIPrice{
		"very_low": {Input: 0.1, Output: 0.5}, "low": {Input: 1, Output: 3}, "normal": {Input: 2, Output: 10},
		"high": {Input: 4, Output: 20}, "very_high": {Input: 8, Output: 40},
	} {
		if got := PriceLevel(p); got != want {
			t.Errorf("PriceLevel(%+v) = %s, want %s", p, got, want)
		}
	}
	show := true
	if _, err := s.SaveAIProvider(ctx, admin, "", "", AIProviderInput{Name: "Gateway", Kind: ai.KindAnthropic, ShowName: &show,
		Models: []store.AIModel{{ID: "m", Input: 4, Output: 20}}}); err != nil {
		t.Fatal(err)
	}
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Chat"})
	ms, err := s.ProjectChatModels(ctx, owner, p.Slug)
	if err != nil || len(ms.Models) != 1 || ms.Models[0].Price == nil || ms.Models[0].Level != "high" || !ms.Models[0].ShowProvider {
		t.Fatalf("models: %v %+v", err, ms)
	}
	if err := s.DB.SetSetting(ctx, settingPricesHiddenPersonal, "true", "test"); err != nil {
		t.Fatal(err)
	}
	ms, _ = s.ProjectChatModels(ctx, owner, p.Slug)
	if ms.Models[0].Price != nil || ms.Models[0].Level != "high" {
		t.Fatalf("hidden prices still sent: %+v", ms.Models[0])
	}
}
