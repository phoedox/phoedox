// Command pricesgen refreshes the AI price list shipped with Phoedox
// (resources/prices/ai-models.json, ADR-0099) from OpenRouter's public
// model list. Check the result against the providers' price pages before
// committing.
//
//	go run ./internal/ai/pricesgen            # fetch from OpenRouter
//	go run ./internal/ai/pricesgen -in x.json # use a saved model list
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/phoedox/phoedox/internal/ai"
)

// makers are the providers whose models the list keeps.
var makers = []string{"anthropic", "openai", "google", "mistralai", "deepseek", "moonshotai", "x-ai"}

func main() {
	in := flag.String("in", "", "saved OpenRouter model list (default: fetch)")
	out := flag.String("out", "resources/prices/ai-models.json", "price list to write")
	flag.Parse()
	data, err := read(*in)
	if err != nil {
		fail(err)
	}
	list, err := ai.ParseOpenRouter(data)
	if err != nil {
		fail(err)
	}
	f := ai.PriceListFile{Updated: time.Now().UTC().Format("2006-01-02")}
	for _, m := range list {
		maker, id, _ := strings.Cut(m.ID, "/")
		if !slices.Contains(makers, maker) {
			continue
		}
		if maker == "anthropic" {
			// Anthropic's API names versions with dashes (claude-opus-5-5).
			id = strings.ReplaceAll(id, ".", "-")
		}
		m.ID, m.Provider = id, maker
		f.Models = append(f.Models, m)
	}
	slices.SortStableFunc(f.Models, func(a, b ai.ListedModel) int {
		if c := strings.Compare(a.Provider, b.Provider); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	})
	b, err := json.MarshalIndent(f, "", " ")
	if err != nil {
		fail(err)
	}
	if err := os.WriteFile(*out, append(b, '\n'), 0o644); err != nil {
		fail(err)
	}
	fmt.Printf("%d models written to %s\n", len(f.Models), *out)
}

func read(path string) ([]byte, error) {
	if path != "" {
		return os.ReadFile(path)
	}
	res, err := http.Get("https://openrouter.ai/api/v1/models")
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("openrouter: %s", res.Status)
	}
	return io.ReadAll(io.LimitReader(res.Body, 32<<20))
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "pricesgen:", err)
	os.Exit(1)
}
