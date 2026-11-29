package core

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/phoedox/phoedox/internal/ai"
	"github.com/phoedox/phoedox/internal/store"
)

// Loading model prices (ADR-0099): a button in the provider form proposes
// prices from a source; people see old → new and apply what they want to
// the form before saving. Nothing changes on the server here.

// Price sources.
const (
	PriceSourcePhoedox    = "phoedox"    // the list shipped with Phoedox
	PriceSourceOpenRouter = "openrouter" // OpenRouter's public model list
	PriceSourceProvider   = "provider"   // the provider's models, prices from the Phoedox list
)

// openRouterModels is OpenRouter's public model list (no key needed).
var openRouterModels = "https://openrouter.ai/api/v1/models"

// openRouterTTL is how long a fetched list is reused.
const openRouterTTL = 15 * time.Minute

var openRouterCache struct {
	sync.Mutex
	at   time.Time
	list []ai.ListedModel
}

// fetchOpenRouter loads OpenRouter's model list (cached for a while). The
// address is fixed, so the default client (with the system's proxy) is fine.
func fetchOpenRouter(ctx context.Context) ([]ai.ListedModel, error) {
	openRouterCache.Lock()
	defer openRouterCache.Unlock()
	if openRouterCache.list != nil && time.Since(openRouterCache.at) < openRouterTTL {
		return openRouterCache.list, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, openRouterModels, nil)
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
		return nil, fmt.Errorf("openrouter: %s", res.Status)
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	if err != nil {
		return nil, err
	}
	list, err := ai.ParseOpenRouter(data)
	if err != nil {
		return nil, err
	}
	openRouterCache.at, openRouterCache.list = time.Now(), list
	return list, nil
}

// PriceLoadInput asks for prices. Models are the models in the form (with
// unsaved changes); Provider is the saved provider whose model list the
// source "provider" asks.
type PriceLoadInput struct {
	Source   string          `json:"source"`
	Provider string          `json:"provider,omitempty"`
	Models   []store.AIModel `json:"models"`
}

// PriceChange is a proposed price for one model.
type PriceChange struct {
	Model string `json:"model"`
	Label string `json:"label,omitempty"`
	// Match is the model's id in the source.
	Match string `json:"match"`
	// New: the model is not in the form yet (source "provider").
	New   bool           `json:"new,omitempty"`
	Old   *store.AIPrice `json:"old,omitempty"`
	Price store.AIPrice  `json:"price"`
}

// PriceLoad is what a source proposes.
type PriceLoad struct {
	Source string `json:"source"`
	// Updated is the date of the Phoedox price list.
	Updated string        `json:"updated,omitempty"`
	Changes []PriceChange `json:"changes"`
	// Same counts models whose prices already match.
	Same int `json:"same"`
	// Unknown are models of the form the source has no price for.
	Unknown []string `json:"unknown"`
	// NoPrice are models the provider offers without a known price.
	NoPrice []string `json:"noPrice,omitempty"`
}

// LoadAIPrices proposes prices for a provider's models from a source.
func (s *Service) LoadAIPrices(ctx context.Context, a Actor, orgRef string, in PriceLoadInput) (PriceLoad, error) {
	if _, err := s.providerOwner(ctx, a, orgRef); err != nil {
		return PriceLoad{}, err
	}
	if len(in.Models) > 100 {
		return PriceLoad{}, invalid("validation.ai_model_id", nil, "at most 100 models")
	}
	out := PriceLoad{Source: in.Source, Changes: []PriceChange{}, Unknown: []string{}}
	var list []ai.ListedModel
	var err error
	switch in.Source {
	case PriceSourcePhoedox, PriceSourceProvider:
		f := ai.PriceList()
		list, out.Updated = f.Models, f.Updated
	case PriceSourceOpenRouter:
		if list, err = fetchOpenRouter(ctx); err != nil {
			detail := trimErr(err)
			return out, invalid("validation.ai_prices_unreachable", map[string]any{"detail": detail}, "the price list could not be loaded: %s", detail)
		}
	default:
		return out, invalid("validation.ai_price_source", nil, "unknown price source %q", in.Source)
	}
	have := map[string]bool{}
	for _, m := range in.Models {
		have[ai.NormalizeModel(m.ID)] = true
		i := ai.MatchModel(m.ID, list)
		if i < 0 {
			out.Unknown = append(out.Unknown, m.ID)
			continue
		}
		cost := m.Cost()
		if cost.Equal(list[i].Price) {
			out.Same++
			continue
		}
		out.Changes = append(out.Changes, PriceChange{Model: m.ID, Label: m.Label, Match: list[i].ID, Old: &cost, Price: list[i].Price})
	}
	if in.Source == PriceSourceProvider {
		ids, err := s.DiscoverAIModels(ctx, a, orgRef, in.Provider)
		if err != nil {
			return out, err
		}
		for _, id := range ids {
			if have[ai.NormalizeModel(id)] {
				continue
			}
			have[ai.NormalizeModel(id)] = true
			i := ai.MatchModel(id, list)
			if i < 0 {
				out.NoPrice = append(out.NoPrice, id)
				continue
			}
			out.Changes = append(out.Changes, PriceChange{Model: id, Label: list[i].Label, Match: list[i].ID, New: true, Price: list[i].Price})
		}
	}
	slices.SortStableFunc(out.Changes, func(x, y PriceChange) int {
		if x.New != y.New {
			if x.New {
				return 1
			}
			return -1
		}
		if x.New {
			return strings.Compare(x.Model, y.Model)
		}
		return 0
	})
	return out, nil
}
