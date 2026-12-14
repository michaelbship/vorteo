import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createOperationRuntime } from "../factory/lean/operation-runtime.js";
import { createLeanStateStore } from "../factory/lean/state.js";
import { createPushNotifications } from "./index.js";

function createLogger(): pino.Logger {
  const logger = {
    child: () => logger,
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };
  return logger as unknown as pino.Logger;
}

describe("push notifications", () => {
  const homes: string[] = [];

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const home of homes.splice(0)) {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("an offline device stops receiving notifications after 48 hours", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "paseo-push-notifications-"));
    homes.push(home);
    const filePath = path.join(home, "push-tokens.json");
    let now = Date.parse("2026-08-10T00:00:00.000Z");
    const deliveries: string[][] = [];
    const pushNotifications = createPushNotifications({
      logger: createLogger(),
      filePath,
      now: () => now,
      deliver: async (tokens) => {
        deliveries.push(tokens);
      },
    });

    pushNotifications.renew("ExponentPushToken[offline-device]");
    now += 48 * 60 * 60 * 1000;
    await pushNotifications.send({ title: "Agent finished", body: "Done" });

    expect(deliveries).toEqual([]);
    expect(JSON.parse(readFileSync(filePath, "utf8"))).toEqual({ subscriptions: [] });
  });

  test("online revocation stops notifications immediately", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "paseo-push-notifications-"));
    homes.push(home);
    const deliveries: string[][] = [];
    const pushNotifications = createPushNotifications({
      logger: createLogger(),
      filePath: path.join(home, "push-tokens.json"),
      now: () => Date.parse("2026-08-10T00:00:00.000Z"),
      deliver: async (tokens) => {
        deliveries.push(tokens);
      },
    });

    pushNotifications.renew("ExponentPushToken[online-device]");
    pushNotifications.revoke("ExponentPushToken[online-device]");
    await pushNotifications.send({ title: "Agent finished", body: "Done" });

    expect(deliveries).toEqual([]);
  });

  test.each([
    ["no registered recipient", null],
    ["HTTP error", () => new Response(null, { status: 503 })],
    ["Expo rejected the ticket", () => Response.json({ data: [{ status: "error" }] })],
    ["Expo omitted the ticket ID", () => Response.json({ data: [{ status: "ok" }] })],
  ] as const)("required push acceptance rejects %s", async (_, response) => {
    const home = mkdtempSync(path.join(tmpdir(), "paseo-push-acceptance-"));
    homes.push(home);
    const fetch = vi.fn(async () => {
      if (!response) throw new Error("No recipient should make a network request.");
      return response();
    });
    vi.stubGlobal("fetch", fetch);
    const push = createPushNotifications({
      logger: createLogger(),
      filePath: path.join(home, "push-tokens.json"),
    });
    if (response) push.renew("ExponentPushToken[fixture]");
    await expect(
      push.send({ title: "Factory alert", body: "Review the alert", requireAcceptance: true }),
    ).rejects.toThrow(/accept/i);
    expect(fetch).toHaveBeenCalledTimes(response ? 1 : 0);
  });

  test("keeps a persisted first Factory alert visible after forge reads fail and the runtime restarts", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "paseo-push-watchdog-"));
    homes.push(home);
    const projectId = "fixture";
    const state = createLeanStateStore(home);
    let now = 0;
    const retryWait = vi.fn(async () => {});
    const describeWait = vi.fn(async () => ({ issue: 7, stage: "checks" as const }));
    const open = (push?: ReturnType<typeof createPushNotifications>) =>
      createOperationRuntime({
        paseoHome: home,
        projectId,
        installation: "host/fixture",
        push,
        state,
        now: () => new Date(now),
        async status() {
          throw new Error("forge fixture details");
        },
        holdsIntake: async () => true,
        ownerThread: async () => null,
        candidate: async () => null,
        runners: {
          open: async () => ({ parked: { kind: "capacity" } }),
          prompt: async () => "gone",
          close: async () => ({ closed: true }),
          reattach: async () => ({ attached: [], gone: [] }),
          lastReply: async () => null,
          onStatus: () => () => {},
        },
        questions: { readQuestions: async () => [], mutateQuestions: async () => [] },
        actions: {
          describeWait,
          retryWait,
          applyDecision: async () => {},
          postSendBack: async () => {},
          sendBackToBuilder: async () => {},
        },
      });
    const runtime = open();
    const key = "issue:7:checks";
    await runtime.watchdog.arm(key, new Date(60_000));
    now = 60_000;
    const before = (await state.read(projectId)).deadlines;
    const describeLocal = vi.fn(() => ({ issue: 7, stage: "checks" as const }));
    await runtime.tickWatchdog({
      alertOnly: true,
      include: (deadline) => deadline.key === key && deadline.since === new Date(1).toISOString(),
      describe: describeLocal,
    });
    expect(describeLocal).not.toHaveBeenCalled();
    await runtime.tickWatchdog({
      alertOnly: true,
      include: (deadline) => deadline.key === key && deadline.since === before[key]?.since,
      describe: describeLocal,
    });
    expect(describeWait).not.toHaveBeenCalled();
    expect(retryWait).not.toHaveBeenCalled();
    expect((await state.read(projectId)).deadlines).toEqual(before);
    expect((await state.read(projectId)).pendingEvents).toEqual([]);
    await expect(open().runtime.status()).resolves.toMatchObject({
      alerts: expect.arrayContaining(["Issue #7 stalled at checks."]),
    });
    await runtime.tickWatchdog();
    expect(retryWait).toHaveBeenCalledOnce();
    await state.mutate(projectId, ({ delivery }) => {
      Object.assign(delivery, {
        waitEscalated: true,
        waitingOn: "Install capacity is temporarily unavailable.",
        waitingForCommit: "a".repeat(40),
      });
    });
    await expect(open().runtime.status()).resolves.toMatchObject({
      installation: "host/fixture",
      issues: [],
      alerts: [
        "Live Factory issue status is unavailable.",
        "Issue #7 stalled at checks.",
        "Delivery is waiting for aaaaaaaaaaaa. Install capacity is temporarily unavailable.",
      ],
    });
    expect((await state.read(projectId)).pendingEvents).toEqual([]);

    const push = createPushNotifications({
      logger: createLogger(),
      filePath: path.join(home, "push-tokens.json"),
    });
    const fetch = vi
      .fn(async () => Response.json({ data: [{ status: "ok", id: "expo-ticket" }] }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    now = 120_000;
    const opsPath = path.join(home, "factory", "lean", "fixture-operations.json");
    await expect(open(push).tickWatchdog()).rejects.toThrow(/watchdog actions failed/i);
    expect(JSON.parse(readFileSync(opsPath, "utf8")).pushes).toEqual({});
    expect(fetch).not.toHaveBeenCalled();
    push.renew("ExponentPushToken[fixture]");
    const retry = open(push);
    await expect(retry.tickWatchdog()).rejects.toThrow(/watchdog actions failed/i);
    expect(JSON.parse(readFileSync(opsPath, "utf8")).pushes).toEqual({});
    await retry.tickWatchdog();
    await retry.tickWatchdog();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(Object.values(JSON.parse(readFileSync(opsPath, "utf8")).pushes)).toEqual([now]);
  });
});
