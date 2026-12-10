import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { AccountOrderStore } from "../../agent/account-order/store.js";
import type { SessionOutboundMessage } from "../../messages.js";
import { UsageSession } from "./usage-session.js";

test("lists reports from usage sources", async () => {
  const emitted: SessionOutboundMessage[] = [];
  const requested: Array<{ forceRefresh?: boolean; reportIds?: string[] }> = [];
  const entry = {
    id: "fixture:one",
    account: {},
    fetchedAt: "2026-01-01T00:00:00.000Z",
    sourceId: "fixture",
    sourceLabel: "Fixture",
    report: { status: "available" as const, windows: [] },
  };
  const usage = new UsageSession({
    isEnabled: () => true,
    emit: (message) => emitted.push(message),
    runtime: {
      async listUsageReports(options) {
        requested.push({ forceRefresh: options.forceRefresh, reportIds: options.reportIds });
        options.onReport?.(entry);
        return [entry];
      },
      async listLegacyUsage() {
        return { fetchedAt: "2026-01-01T00:00:00.000Z", providers: [] };
      },
    },
    logger: pino({ level: "silent" }),
  });

  await usage.handleListReports({ type: "usage.list_reports.request", requestId: "list" });
  expect(requested).toEqual([{ forceRefresh: undefined, reportIds: undefined }]);
  expect(emitted).toEqual([
    { type: "usage.list_reports.update", payload: { requestId: "list", report: entry } },
    { type: "usage.list_reports.response", payload: { requestId: "list", error: null } },
  ]);
});

test("surfaces a legacy usage-list failure as an rpc_error envelope", async () => {
  const emitted: SessionOutboundMessage[] = [];
  const usage = new UsageSession({
    isEnabled: () => true,
    emit: (message) => emitted.push(message),
    runtime: {
      async listUsageReports() {
        return [];
      },
      async listLegacyUsage(): Promise<never> {
        throw new Error("quota service down");
      },
    },
    logger: pino({ level: "silent" }),
  });
  await usage.handleLegacyList({ type: "provider.usage.list.request", requestId: "u1" });
  expect(emitted[0]).toMatchObject({
    type: "rpc_error",
    payload: { requestId: "u1", code: "provider_usage_list_failed" },
  });
});

test("request failures terminate with an error response and no updates", async () => {
  const emitted: SessionOutboundMessage[] = [];
  const usage = new UsageSession({
    isEnabled: () => true,
    emit: (message) => emitted.push(message),
    logger: pino({ level: "silent" }),
  });
  await usage.handleListReports({ type: "usage.list_reports.request", requestId: "failed" });
  expect(emitted).toEqual([
    {
      type: "usage.list_reports.response",
      payload: { requestId: "failed", error: "Plugin runtime is unavailable" },
    },
  ]);
});

test("off rejects both protocols before runtime discovery and turning on restores reports", async () => {
  let enabled = false;
  let calls = 0;
  const emitted: SessionOutboundMessage[] = [];
  const usage = new UsageSession({
    isEnabled: () => enabled,
    emit: (message) => emitted.push(message),
    logger: pino({ level: "silent" }),
    runtime: {
      async listUsageReports() {
        calls++;
        return [];
      },
      async listLegacyUsage() {
        calls++;
        return { fetchedAt: "now", providers: [] };
      },
    },
  });
  await usage.handleListReports({ type: "usage.list_reports.request", requestId: "off" });
  await usage.handleLegacyList({ type: "provider.usage.list.request", requestId: "old" });
  expect(calls).toBe(0);
  expect(emitted[0]).toMatchObject({ payload: { error: "Usage is off on this host." } });
  expect(emitted[1]).toMatchObject({
    type: "rpc_error",
    payload: { error: "Usage is off on this host." },
  });
  enabled = true;
  await usage.handleListReports({ type: "usage.list_reports.request", requestId: "on" });
  expect(calls).toBe(1);
  expect(emitted[2]).toMatchObject({ payload: { error: null } });
});

test("only the owner's app changes the account order; anyone may read it", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "account-order-session-"));
  try {
    let ownerApp = false;
    const emitted: SessionOutboundMessage[] = [];
    const usage = new UsageSession({
      isEnabled: () => true,
      emit: (message) => emitted.push(message),
      logger: pino({ level: "silent" }),
      accountOrderStore: new AccountOrderStore({ paseoHome: home }),
      isOwnerApp: () => ownerApp,
    });
    const order = {
      version: 1,
      enabled: true,
      rows: [{ account: "claude-home" }, { account: "claude-studio" }],
      afterLast: "ask",
    };
    const set = {
      type: "usage.account_order.set.request" as const,
      requestId: "set",
      order,
      expectedRevision: null,
    };

    await usage.handleAccountOrder(set);
    expect(emitted.at(-1)).toMatchObject({
      type: "rpc_error",
      payload: { requestId: "set", code: "account_order_forbidden" },
    });
    expect(await readdir(home)).toEqual([]);

    ownerApp = true;
    await usage.handleAccountOrder(set);
    ownerApp = false;
    await usage.handleAccountOrder({
      type: "usage.account_order.get.request",
      requestId: "get",
    });
    expect(emitted.slice(-2)).toEqual([
      {
        type: "usage.account_order.set.response",
        payload: { requestId: "set", order, revision: 1, problem: null },
      },
      {
        type: "usage.account_order.get.response",
        payload: { requestId: "get", order, revision: 1, problem: null },
      },
    ]);
    ownerApp = true;
    await usage.handleAccountOrder({
      ...set,
      requestId: "clear",
      order: null,
      expectedRevision: 1,
    });
    ownerApp = false;
    await usage.handleAccountOrder({
      type: "usage.account_order.get.request",
      requestId: "cleared",
    });
    expect(emitted.slice(-2)).toEqual([
      {
        type: "usage.account_order.set.response",
        payload: { requestId: "clear", order: null, revision: 2, problem: null },
      },
      {
        type: "usage.account_order.get.response",
        payload: { requestId: "cleared", order: null, revision: 2, problem: null },
      },
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
