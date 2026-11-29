package ai

import (
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"strings"
	"sync"

	"github.com/phoedox/phoedox/resources"
)

// Price sources (ADR-0099): the price list shipped with Phoedox and
// OpenRouter's public model list. Providers such as Anthropic and OpenAI
// list their models but publish no prices over their APIs.

// ListedModel is a model with its price in a price list.
type ListedModel struct {
	// Provider is the maker (anthropic, openai, google, …).
	Provider string `json:"provider"`
	ID       string `json:"id"`
	Label    string `json:"label,omitempty"`
	Price
}

// PriceListFile is the price list shipped with Phoedox.
type PriceListFile struct {
	// Updated is the day the list was last checked (YYYY-MM-DD).
	Updated string        `json:"updated"`
	Models  []ListedModel `json:"models"`
}

var priceList = sync.OnceValue(func() PriceListFile {
	var f PriceListFile
	if err := json.Unmarshal(resources.AIPrices(), &f); err != nil {
		panic("ai: bad price list: " + err.Error())
	}
	return f
})

// PriceList returns the price list shipped with Phoedox.
func PriceList() PriceListFile { return priceList() }

// openRouterPrice is a price in OpenRouter's model list: US dollars per
// token as strings.
type openRouterPrice struct {
	Prompt       string `json:"prompt"`
	Completion   string `json:"completion"`
	CacheRead    string `json:"input_cache_read"`
	CacheWrite   string `json:"input_cache_write"`
	CacheWrite1h string `json:"input_cache_write_1h"`
}

// ParseOpenRouter reads OpenRouter's model list (GET /api/v1/models).
// Variants such as ":batch" or ":free" and aliases ("~…-latest") are left
// out; ids stay OpenRouter's ("anthropic/claude-opus-5.5").
func ParseOpenRouter(data []byte) ([]ListedModel, error) {
	var doc struct {
		Data []struct {
			ID           string `json:"id"`
			Name         string `json:"name"`
			Architecture struct {
				Output []string `json:"output_modalities"`
			} `json:"architecture"`
			Pricing *struct {
				openRouterPrice
				Overrides []struct {
					MinPrompt int64 `json:"min_prompt_tokens"`
					openRouterPrice
				} `json:"overrides"`
			} `json:"pricing"`
		} `json:"data"`
	}
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, err
	}
	if len(doc.Data) == 0 {
		return nil, errors.New("no models in the list")
	}
	var out []ListedModel
	for _, m := range doc.Data {
		if m.Pricing == nil || strings.ContainsAny(m.ID, ":~") || !strings.Contains(m.ID, "/") {
			continue
		}
		if len(m.Architecture.Output) > 0 && !(len(m.Architecture.Output) == 1 && m.Architecture.Output[0] == "text") {
			continue
		}
		base, ok := m.Pricing.price(nil)
		if !ok {
			continue
		}
		for _, o := range m.Pricing.Overrides {
			t, ok := o.price(&base)
			if !ok || o.MinPrompt <= 0 {
				continue
			}
			base.Tiers = append(base.Tiers, Tier{MinInput: o.MinPrompt, Input: t.Input, Output: t.Output, CacheRead: t.CacheRead, CacheWrite: t.CacheWrite, CacheWrite1h: t.CacheWrite1h})
		}
		provider, _, _ := strings.Cut(m.ID, "/")
		label := m.Name
		if _, after, ok := strings.Cut(label, ": "); ok {
			label = after
		}
		out = append(out, ListedModel{Provider: provider, ID: m.ID, Label: label, Price: base})
	}
	return out, nil
}

// price converts a price per token to a price per million tokens. Fields
// missing in a tier come from the base price.
func (p openRouterPrice) price(base *Price) (Price, bool) {
	conv := func(s string, fallback float64) (float64, bool) {
		if s == "" {
			return fallback, true
		}
		v, err := strconv.ParseFloat(s, 64)
		if err != nil || v < 0 || math.IsNaN(v) || math.IsInf(v, 0) {
			return 0, false
		}
		// Round away float noise (0.000008 × 10⁶ = 7.999999…).
		return math.Round(v*1e12) / 1e6, true
	}
	var b Price
	if base != nil {
		b = *base
	}
	var out Price
	var ok [5]bool
	out.Input, ok[0] = conv(p.Prompt, b.Input)
	out.Output, ok[1] = conv(p.Completion, b.Output)
	out.CacheRead, ok[2] = conv(p.CacheRead, b.CacheRead)
	out.CacheWrite, ok[3] = conv(p.CacheWrite, b.CacheWrite)
	out.CacheWrite1h, ok[4] = conv(p.CacheWrite1h, b.CacheWrite1h)
	if ok != [5]bool{true, true, true, true, true} {
		return Price{}, false
	}
	// Prompt "-1" or similar marks dynamic prices (routers); skip those.
	if base == nil && p.Prompt == "" && p.Completion == "" {
		return Price{}, false
	}
	return out, true
}

// NormalizeModel makes model ids of different sources comparable: lower
// case, no maker prefix ("anthropic/"), dots as dashes ("claude-opus-5.5"
// = "claude-opus-5-5").
func NormalizeModel(id string) string {
	id = strings.ToLower(strings.TrimSpace(id))
	if i := strings.LastIndex(id, "/"); i >= 0 {
		id = id[i+1:]
	}
	if i := strings.Index(id, ":"); i >= 0 {
		id = id[:i]
	}
	return strings.ReplaceAll(id, ".", "-")
}

// MatchModel finds the entry of a list for a model id: the same id after
// NormalizeModel, else the longest entry the id starts with followed by
// "-" (dated ids such as "claude-haiku-5-5-20261001"). It returns -1 when
// nothing matches.
func MatchModel(id string, list []ListedModel) int {
	n := NormalizeModel(id)
	best, bestLen := -1, 0
	for i, m := range list {
		c := NormalizeModel(m.ID)
		if c == n {
			return i
		}
		if strings.HasPrefix(n, c+"-") && len(c) > bestLen {
			best, bestLen = i, len(c)
		}
	}
	return best
}
