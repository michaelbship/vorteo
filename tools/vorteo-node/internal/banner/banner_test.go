package banner

import (
	"strings"
	"testing"
)

func TestColliderFrameRendersWordmarkBadgeAndFooter(t *testing.T) {
	lines := ColliderFrame(1.25, 96, 28, false, "WORKER")
	if len(lines) == 0 {
		t.Fatal("expected non-empty collider frame for 96x28 terminal")
	}
	joined := strings.Join(lines, "\n")
	if !strings.Contains(joined, "YOUR MACHINE. YOUR AGENTS. YOUR COMMAND.") {
		t.Fatal("expected Vorteo footer in collider frame")
	}
	if !strings.Contains(joined, "WORKER") {
		t.Fatal("expected WORKER badge in collider frame")
	}
	if !strings.Contains(joined, "■") {
		t.Fatal("expected VORTEO wordmark strokes in collider frame")
	}

	colored := ColliderFrame(1.25, 96, 28, true, "WORKER")
	if !strings.Contains(strings.Join(colored, "\n"), "\x1b[38;5;82m") {
		t.Fatal("expected ANSI green palette in colored collider frame")
	}

	if small := ColliderFrame(0, 40, 10, false, ""); len(small) != 0 {
		t.Fatalf("expected nil frame on tiny terminal, got %d lines", len(small))
	}
}
