package sys

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

func TestTailscaleCacheTTLAndNegativeTTL(t *testing.T) {
	origNow := tailscaleNowFn
	origFind := tailscaleFindBinFn
	origExec := tailscaleExecFn
	t.Cleanup(func() {
		tailscaleCacheMu.Lock()
		tailscaleNowFn = origNow
		tailscaleFindBinFn = origFind
		tailscaleExecFn = origExec
		tailscaleExpiresAt = time.Time{}
		tailscaleCachedKey = nil
		tailscaleCachedIP = ""
		tailscaleCacheMu.Unlock()
	})

	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	var calls atomic.Int32
	var shouldFail atomic.Bool

	tailscaleCacheMu.Lock()
	tailscaleExpiresAt = time.Time{}
	tailscaleCachedKey = nil
	tailscaleCachedIP = ""
	tailscaleNowFn = func() time.Time { return now }
	tailscaleFindBinFn = func() string { return "/fake/tailscale" }
	tailscaleExecFn = func(ctx context.Context, _ string, args ...string) ([]byte, error) {
		if _, ok := ctx.Deadline(); !ok {
			t.Errorf("expected context deadline on tailscale exec")
		}
		calls.Add(1)
		if shouldFail.Load() {
			return nil, errors.New("simulated timeout")
		}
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

	// Advance past positive TTL and simulate transient failure -> short 5s negative TTL.
	shouldFail.Store(true)
	now = now.Add(tailscaleCacheTTL + time.Second)
	if got := TailscaleReachableHost(); got != "" {
		t.Fatalf("expected empty host on failure, got %q", got)
	}

	// Recovery within 6s (well below 60s) must re-probe and succeed!
	shouldFail.Store(false)
	now = now.Add(tailscaleNegCacheTTL + time.Second)
	if got := ResolveReachableEndpoint("0.0.0.0:9443"); got != "studio.tailnet.ts.net:9443" {
		t.Fatalf("ResolveReachableEndpoint after negative TTL = %q, want studio.tailnet.ts.net:9443", got)
	}
}
