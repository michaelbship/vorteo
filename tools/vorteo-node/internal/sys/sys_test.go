package sys

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

func TestTailscaleCacheTTLAndTimeout(t *testing.T) {
	origNow := tailscaleNowFn
	origFind := tailscaleFindBinFn
	origExec := tailscaleExecFn
	t.Cleanup(func() {
		tailscaleCacheMu.Lock()
		tailscaleNowFn = origNow
		tailscaleFindBinFn = origFind
		tailscaleExecFn = origExec
		tailscaleCachedAt = time.Time{}
		tailscaleCachedKey = nil
		tailscaleCachedIP = ""
		tailscaleCacheMu.Unlock()
	})

	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	var calls atomic.Int32

	tailscaleCacheMu.Lock()
	tailscaleCachedAt = time.Time{}
	tailscaleCachedKey = nil
	tailscaleCachedIP = ""
	tailscaleNowFn = func() time.Time { return now }
	tailscaleFindBinFn = func() string { return "/fake/tailscale" }
	tailscaleExecFn = func(ctx context.Context, _ string, args ...string) ([]byte, error) {
		if _, ok := ctx.Deadline(); !ok {
			t.Errorf("expected context deadline on tailscale exec")
		}
		calls.Add(1)
		if len(args) > 0 && args[0] == "status" {
			return []byte(`{"Self":{"DNSName":"studio.tailnet.ts.net.","TailscaleIPs":["100.64.0.10"]}}`), nil
		}
		return []byte("100.64.0.10\n"), nil
	}
	tailscaleCacheMu.Unlock()

	for i := 0; i < 8; i++ {
		if got := TailscaleReachableHost(); got != "studio.tailnet.ts.net" {
			t.Fatalf("call %d: TailscaleReachableHost() = %q, want studio.tailnet.ts.net", i, got)
		}
		if key := ProbeTailscaleKey(); key == nil || key.DNSName != "studio.tailnet.ts.net" {
			t.Fatalf("call %d: ProbeTailscaleKey() = %+v", i, key)
		}
	}
	if c := calls.Load(); c != 1 {
		t.Fatalf("expected 1 tailscale invocation within 60s TTL, got %d", c)
	}

	// Advance past TTL and verify refresh runs once.
	now = now.Add(tailscaleCacheTTL + time.Second)
	if got := ResolveReachableEndpoint("0.0.0.0:9443"); got != "studio.tailnet.ts.net:9443" {
		t.Fatalf("ResolveReachableEndpoint = %q, want studio.tailnet.ts.net:9443", got)
	}
	if c := calls.Load(); c != 2 {
		t.Fatalf("expected 2 tailscale invocations after TTL expiry, got %d", c)
	}
}
