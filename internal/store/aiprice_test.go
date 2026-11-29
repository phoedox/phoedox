package store

import "testing"

func TestAIModelChargeOf(t *testing.T) {
	pct := func(v float64) *float64 { return &v }
	m := AIModel{ID: "m", Input: 8, Output: 40, CacheRead: 0.8, CacheWrite: 10}
	if got := m.ChargeOf(); got != (AIPrice{8, 40, 0.8, 10}) {
		t.Fatalf("no own price: %+v", got)
	}
	m.Charge = &AIPrice{Input: 9, Output: 45}
	if got := m.ChargeOf(); got != (AIPrice{Input: 9, Output: 45}) {
		t.Fatalf("own prices: %+v", got)
	}
	m.ChargePercent = pct(25) // the markup wins over own prices
	if got := m.ChargeOf(); got != (AIPrice{10, 50, 1, 12.5}) {
		t.Fatalf("markup: %+v", got)
	}
	m.ChargePercent = pct(-100)
	if got := m.ChargeOf(); got != (AIPrice{}) {
		t.Fatalf("free: %+v", got)
	}
}
