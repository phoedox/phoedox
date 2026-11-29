package store

import "testing"

func TestAIModelChargeOf(t *testing.T) {
	pct := func(v float64) *float64 { return &v }
	m := AIModel{ID: "m", Input: 8, Output: 40, CacheRead: 0.8, CacheWrite: 10}
	if got := m.ChargeOf(); !got.Equal(AIPrice{Input: 8, Output: 40, CacheRead: 0.8, CacheWrite: 10}) {
		t.Fatalf("no own price: %+v", got)
	}
	m.Charge = &AIPrice{Input: 9, Output: 45}
	if got := m.ChargeOf(); !got.Equal(AIPrice{Input: 9, Output: 45}) {
		t.Fatalf("own prices: %+v", got)
	}
	m.ChargePercent = pct(25) // the markup wins over own prices
	if got := m.ChargeOf(); !got.Equal(AIPrice{Input: 10, Output: 50, CacheRead: 1, CacheWrite: 12.5}) {
		t.Fatalf("markup: %+v", got)
	}
	m.Tiers = []AIPriceTier{{MinInput: 100_000, Input: 16, Output: 80}}
	if got := m.ChargeOf(); len(got.Tiers) != 1 || got.Tiers[0].Input != 20 || got.Tiers[0].Output != 100 || got.Tiers[0].MinInput != 100_000 {
		t.Fatalf("markup on tiers: %+v", got.Tiers)
	}
	m.Tiers = nil
	m.ChargePercent = pct(-100)
	if got := m.ChargeOf(); !got.Equal(AIPrice{}) {
		t.Fatalf("free: %+v", got)
	}
}
