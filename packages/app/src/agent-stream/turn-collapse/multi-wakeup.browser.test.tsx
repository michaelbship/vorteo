import React, { act, useCallback, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import { applyStreamEvent, hydrateStreamState, type StreamItem } from "@/types/stream";
import { createStreamPresentation } from "../presentation";
import { buildAgentStreamRenderModel } from "../model";
import { layoutStream } from "../layout";
import { resolveStreamRenderStrategy } from "../strategy-resolver";

vi.mock("expo-router", () => ({
  usePathname: () => "/",
  useLocalSearchParams: () => ({}),
  useGlobalSearchParams: () => ({}),
  router: { push: vi.fn(), replace: vi.fn(), navigate: vi.fn() },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), navigate: vi.fn() }),
}));

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => {
  document.body.innerHTML = "";
});

function buildMultiWakeupEvents(): { event: AgentStreamEventPayload; timestamp: Date }[] {
  return [
    {
      timestamp: new Date("2026-12-06T12:00:00.000Z"),
      event: {
        type: "timeline",
        provider: "claude",
        turnId: "turn-multi",
        item: { type: "user_message", messageId: "u-1", text: "Audit Mira and launch checks" },
      },
    },
    {
      timestamp: new Date("2026-12-06T12:00:02.000Z"),
      event: {
        type: "timeline",
        provider: "claude",
        turnId: "turn-multi",
        item: {
          type: "tool_call",
          callId: "bash-1",
          name: "Bash",
          status: "completed",
          error: null,
          detail: { type: "shell", command: "git status" },
        },
      },
    },
    {
      timestamp: new Date("2026-12-06T12:00:10.000Z"),
      event: {
        type: "timeline",
        provider: "claude",
        turnId: "turn-multi",
        item: {
          type: "assistant_message",
          messageId: "reply-a",
          text: "Reply A: audited Mira config and launched background checks.\n\n- Found two gate blockers",
        },
      },
    },
    {
      timestamp: new Date("2026-12-06T12:03:00.000Z"),
      event: {
        type: "timeline",
        provider: "claude",
        turnId: "turn-multi",
        item: {
          type: "tool_call",
          callId: "task_notification_wake1",
          name: "task_notification",
          status: "completed",
          error: null,
          detail: { type: "plain_text", text: "Background subagent completed" },
          metadata: { synthetic: true, source: "claude_task_notification" },
        },
      },
    },
    {
      timestamp: new Date("2026-12-06T12:03:02.000Z"),
      event: {
        type: "timeline",
        provider: "claude",
        turnId: "turn-multi",
        item: {
          type: "tool_call",
          callId: "bash-2",
          name: "Bash",
          status: "completed",
          error: null,
          detail: { type: "shell", command: "npm test" },
        },
      },
    },
    {
      timestamp: new Date("2026-12-06T12:03:15.000Z"),
      event: {
        type: "timeline",
        provider: "claude",
        turnId: "turn-multi",
        item: {
          type: "assistant_message",
          messageId: "reply-b",
          text: "Reply B: subagent report confirmed all checks passed.",
        },
      },
    },
    {
      timestamp: new Date("2026-12-06T12:07:00.000Z"),
      event: {
        type: "timeline",
        provider: "claude",
        turnId: "turn-multi",
        item: {
          type: "tool_call",
          callId: "task_notification_wake2",
          name: "task_notification",
          status: "completed",
          error: null,
          detail: { type: "plain_text", text: "Follow-up task finished" },
          metadata: { synthetic: true, source: "claude_task_notification" },
        },
      },
    },
    {
      timestamp: new Date("2026-12-06T12:07:05.000Z"),
      event: {
        type: "timeline",
        provider: "claude",
        turnId: "turn-multi",
        item: {
          type: "assistant_message",
          messageId: "reply-c",
          text: "Posted comment, standing by.",
        },
      },
    },
    {
      timestamp: new Date("2026-12-06T12:07:06.000Z"),
      event: {
        type: "turn_completed",
        provider: "claude",
        turnId: "turn-multi",
      },
    },
  ];
}

const DESKTOP_STYLE = { width: 960, fontFamily: "sans-serif", padding: 12 };
const MOBILE_STYLE = { width: 360, fontFamily: "sans-serif", padding: 12 };
const ROW_STYLE = { marginBottom: 8 };

function renderRowBody(item: StreamItem) {
  if (item.kind === "assistant_message") {
    return <div data-testid={`assistant-${item.id}`}>{item.text}</div>;
  }
  if (item.kind === "user_message") {
    return <div data-testid={`user-${item.id}`}>{item.text}</div>;
  }
  if (item.kind === "tool_call") {
    const callId = item.payload.source === "agent" ? item.payload.data.callId : item.id;
    return (
      <div data-testid={`tool-${callId}`}>
        {item.payload.source === "agent" ? item.payload.data.name : "tool"}
      </div>
    );
  }
  return null;
}

function StreamHarness({
  tail,
  head,
  isMobile,
}: {
  tail: StreamItem[];
  head: StreamItem[];
  isMobile: boolean;
}) {
  const [expandedHosts, setExpandedHosts] = useState<ReadonlySet<string>>(() => new Set());
  const present = useMemo(() => createStreamPresentation(), []);
  const handleToggle = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    const hostId = event.currentTarget.dataset.hostId;
    if (!hostId) return;
    setExpandedHosts((prev) => {
      const next = new Set(prev);
      if (next.has(hostId)) next.delete(hostId);
      else next.add(hostId);
      return next;
    });
  }, []);
  const presentation = present({
    tail,
    head,
    transform: undefined,
    display: "collapseTurns",
    expandedTurnHostIds: expandedHosts,
    isTurnActive: false,
  });
  const model = buildAgentStreamRenderModel({
    isTurnActive: false,
    activeTurnStartedAt: null,
    tail: presentation.tail,
    head: presentation.head,
    platform: "web",
    isMobileBreakpoint: isMobile,
  });
  const layout = layoutStream({
    strategy: resolveStreamRenderStrategy({ platform: "web", isMobileBreakpoint: isMobile }),
    isTurnActive: false,
    history: model.segments.historyMounted,
    liveHead: model.segments.liveHead,
    timingByItemId: model.turnTiming.byItemId,
  });
  const rows = [...layout.history, ...layout.liveHead];

  return (
    <div style={isMobile ? MOBILE_STYLE : DESKTOP_STYLE}>
      {rows.map(({ item }) => {
        const turn = presentation.turns.turnsByHostId.get(item.id);
        return (
          <div key={item.id} data-testid={`row-${item.id}`} style={ROW_STYLE}>
            {renderRowBody(item)}
            {turn ? (
              <button
                type="button"
                data-host-id={item.id}
                data-testid={`turn-summary-${item.id}`}
                onClick={handleToggle}
              >
                {turn.expanded ? "Hide work" : `${turn.summary.tools.commandCount} command`}
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

describe("multi-wakeup turn collapse browser rendering", () => {
  it.each([
    { label: "desktop", width: 1280, height: 800, isMobile: false },
    { label: "mobile PWA", width: 390, height: 844, isMobile: true },
  ])(
    "renders replies A, B, and C visibly in chronological order on $label (live and post-reload)",
    async ({ width, height, isMobile }) => {
      await page.viewport(width, height);
      const events = buildMultiWakeupEvents();

      // 1. Live streaming
      let liveState: { tail: StreamItem[]; head: StreamItem[] } = { tail: [], head: [] };
      for (const entry of events) {
        liveState = applyStreamEvent({
          ...liveState,
          event: entry.event,
          timestamp: entry.timestamp,
        });
      }

      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);

      try {
        act(() => {
          root.render(
            <StreamHarness tail={liveState.tail} head={liveState.head} isMobile={isMobile} />,
          );
        });

        const assertRepliesVisible = () => {
          const texts = Array.from(container.querySelectorAll('[data-testid^="assistant-"]')).map(
            (el) => {
              const rect = el.getBoundingClientRect();
              expect(rect.height).toBeGreaterThan(0);
              expect(rect.width).toBeGreaterThan(0);
              return el.textContent ?? "";
            },
          );
          expect(texts).toEqual([
            "Reply A: audited Mira config and launched background checks.\n\n- Found two gate blockers",
            "Reply B: subagent report confirmed all checks passed.",
            "Posted comment, standing by.",
          ]);
        };

        assertRepliesVisible();
        // Tool calls stay folded behind their per-segment summary buttons initially.
        expect(container.querySelector('[data-testid="tool-bash-1"]')).toBeNull();
        expect(container.querySelector('[data-testid="tool-bash-2"]')).toBeNull();
        const firstSummary = container.querySelector(
          '[data-testid="turn-summary-u-1"]',
        ) as HTMLButtonElement | null;
        expect(firstSummary).not.toBeNull();

        // Expanding reveals the folded tool call while keeping all three replies visible.
        act(() => {
          firstSummary!.click();
        });
        expect(container.querySelector('[data-testid="tool-bash-1"]')).not.toBeNull();
        assertRepliesVisible();

        // 2. Post-reload hydration (legacy replay without turnId)
        const replayEvents = events
          .filter((entry) => entry.event.type === "timeline")
          .map((entry) => {
            if (entry.event.type !== "timeline") return entry;
            const { turnId: _omitted, ...rest } = entry.event;
            return { timestamp: entry.timestamp, event: rest };
          });
        const hydrated = hydrateStreamState(replayEvents);

        act(() => {
          root.render(<StreamHarness tail={hydrated} head={[]} isMobile={isMobile} />);
        });
        assertRepliesVisible();
      } finally {
        act(() => root.unmount());
      }
    },
  );
});
