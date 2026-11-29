package ai

import "testing"

func TestCostMicrosTiers(t *testing.T) {
	p := Price{Input: 0.1, Output: 0.5, CacheRead: 0.01, CacheWrite: 0.125, CacheWrite1h: 0.2,
		Tiers: []Tier{{MinInput: 100_000, Input: 0.5, Output: 2.5, CacheRead: 0.05, CacheWrite: 0.625, CacheWrite1h: 1}}}
	// Below the tier: base prices.
	if got := CostMicros(Usage{Input: 10_000, Output: 1_000}, p); got != 1_000+500 {
		t.Fatalf("base: %d", got)
	}
	// Cache reads count toward the tier: 60k input + 40k cache read = 100k.
	u := Usage{Input: 60_000, CacheRead: 40_000, Output: 1_000}
	if got := CostMicros(u, p); got != 30_000+2_000+2_500 {
		t.Fatalf("tier: %d", got)
	}
	// One-hour cache writes have their own price; without one, twice the input.
	if got := CostMicros(Usage{CacheWrite1h: 1_000}, p); got != 200 {
		t.Fatalf("1h: %d", got)
	}
	if got := CostMicros(Usage{CacheWrite1h: 1_000}, Price{Input: 3}); got != 6_000 {
		t.Fatalf("1h fallback: %d", got)
	}
	// The highest reached tier wins, in any order.
	q := Price{Input: 1, Tiers: []Tier{{MinInput: 200, Input: 3}, {MinInput: 100, Input: 2}}}
	for in, want := range map[int64]float64{99: 1, 100: 2, 199: 2, 200: 3, 1000: 3} {
		if got := q.At(in).Input; got != want {
			t.Fatalf("At(%d) = %v, want %v", in, got, want)
		}
	}
}

func TestPriceEqualAndScale(t *testing.T) {
	a := Price{Input: 1, Tiers: []Tier{{MinInput: 1, Input: 2}, {MinInput: 5, Input: 3}}}
	b := Price{Input: 1, Tiers: []Tier{{MinInput: 5, Input: 3}, {MinInput: 1, Input: 2}}}
	if !a.Equal(b) || a.Equal(Price{Input: 1}) {
		t.Fatal("Equal")
	}
	s := a.Scale(1.5)
	if s.Input != 1.5 || s.Tiers[1].Input != 4.5 || s.Tiers[1].MinInput != 5 || a.Tiers[1].Input != 3 {
		t.Fatalf("Scale: %+v", s)
	}
}

func TestParseOpenRouter(t *testing.T) {
	data := []byte(`{"data":[
	 {"id":"anthropic/claude-haiku-5.5","name":"Anthropic: Claude Haiku 5.5","architecture":{"output_modalities":["text"]},
	  "pricing":{"prompt":"0.0000001","completion":"0.0000005","input_cache_read":"0.00000001","input_cache_write":"0.000000125","input_cache_write_1h":"0.0000002",
	   "overrides":[{"min_prompt_tokens":100000,"prompt":"0.0000005","completion":"0.0000025"}]}},
	 {"id":"anthropic/claude-haiku-5.5:batch","name":"batch","pricing":{"prompt":"0.00000005","completion":"0.00000025"}},
	 {"id":"~anthropic/claude-haiku-latest","name":"alias","pricing":{"prompt":"0.0000001","completion":"0.0000005"}},
	 {"id":"openai/gpt-image","name":"OpenAI: Image","architecture":{"output_modalities":["image"]},"pricing":{"prompt":"0.000001","completion":"0.000001"}},
	 {"id":"openai/gpt-5.5","name":"OpenAI: GPT-5.5","pricing":{"prompt":"0.000008","completion":"0.00003"}}
	]}`)
	list, err := ParseOpenRouter(data)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 {
		t.Fatalf("models: %+v", list)
	}
	h := list[0]
	if h.ID != "anthropic/claude-haiku-5.5" || h.Provider != "anthropic" || h.Label != "Claude Haiku 5.5" {
		t.Fatalf("haiku: %+v", h)
	}
	if h.Input != 0.1 || h.Output != 0.5 || h.CacheRead != 0.01 || h.CacheWrite != 0.125 || h.CacheWrite1h != 0.2 {
		t.Fatalf("haiku price: %+v", h.Price)
	}
	// Missing tier fields come from the base price.
	if len(h.Tiers) != 1 || h.Tiers[0] != (Tier{MinInput: 100_000, Input: 0.5, Output: 2.5, CacheRead: 0.01, CacheWrite: 0.125, CacheWrite1h: 0.2}) {
		t.Fatalf("haiku tier: %+v", h.Tiers)
	}
	if list[1].Input != 8 || list[1].Output != 30 {
		t.Fatalf("no float noise: %+v", list[1].Price)
	}
	if _, err := ParseOpenRouter([]byte(`{"data":[]}`)); err == nil {
		t.Fatal("empty list must fail")
	}
}

func TestMatchModel(t *testing.T) {
	list := []ListedModel{{ID: "claude-haiku-5-5"}, {ID: "anthropic/claude-opus-5.5"}, {ID: "gpt-5.5"}, {ID: "gpt-5.5-pro"}}
	for id, want := range map[string]int{
		"claude-haiku-5-5":           0,
		"claude-haiku-5-5-20261001":  0,
		"anthropic/claude-haiku-5.5": 0,
		"claude-opus-5-5":            1,
		"openai/gpt-5.5":             2,
		"gpt-5.5-pro-2026":           3,
		"gpt-4o":                     -1,
		"claude-haiku":               -1,
	} {
		if got := MatchModel(id, list); got != want {
			t.Errorf("MatchModel(%q) = %d, want %d", id, got, want)
		}
	}
}

func TestPriceList(t *testing.T) {
	f := PriceList()
	if f.Updated == "" || len(f.Models) < 10 {
		t.Fatalf("price list: %s, %d models", f.Updated, len(f.Models))
	}
	if p := PriceOf("claude-opus-5-5", nil); p.Input <= 0 || p.Output <= p.Input {
		t.Fatalf("opus: %+v", p)
	}
	for _, m := range f.Models {
		if m.Provider == "" || m.ID == "" || m.Input < 0 || m.Output < 0 {
			t.Fatalf("bad entry %+v", m)
		}
	}
}
