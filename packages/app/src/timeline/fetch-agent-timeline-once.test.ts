import { expect, test } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { fetchAgentTimelineOnce } from "./fetch-agent-timeline-once";

type TimelinePage = Awaited<ReturnType<DaemonClient["fetchAgentTimeline"]>>;

test("concurrent identical timeline reads share one request", async () => {
  let resolvePage: (page: TimelinePage) => void = () => {};
  const page = new Promise<TimelinePage>((resolve) => {
    resolvePage = resolve;
  });
  const requests: Array<{ agentId: string; direction: string }> = [];
  const client = {
    fetchAgentTimeline: async (
      agentId: string,
      request: Parameters<DaemonClient["fetchAgentTimeline"]>[1],
    ) => {
      requests.push({ agentId, direction: request?.direction ?? "tail" });
      return page;
    },
  };
  const request = { direction: "tail" as const, limit: 100, projection: "projected" as const };

  const first = fetchAgentTimelineOnce(client, "agent", request);
  const second = fetchAgentTimelineOnce(client, "agent", request);
  resolvePage({ hasNewer: false } as TimelinePage);

  await expect(Promise.all([first, second])).resolves.toHaveLength(2);
  expect(requests).toEqual([{ agentId: "agent", direction: "tail" }]);
});

test("a read requested after a chat's release does not share a request from before it", async () => {
  const pages: Array<(page: TimelinePage) => void> = [];
  const client = {
    fetchAgentTimeline: (_agentId: string) =>
      new Promise<TimelinePage>((resolve) => {
        pages.push(resolve);
      }),
  };
  const request = { direction: "tail" as const, limit: 100, projection: "projected" as const };

  const beforeRelease = fetchAgentTimelineOnce(client, "agent", request, 0);
  const afterRelease = fetchAgentTimelineOnce(client, "agent", request, 1);
  expect(pages).toHaveLength(2);
  pages[0]?.({ hasNewer: true } as TimelinePage);
  pages[1]?.({ hasNewer: false } as TimelinePage);

  await expect(beforeRelease).resolves.toEqual({ hasNewer: true });
  await expect(afterRelease).resolves.toEqual({ hasNewer: false });
});
