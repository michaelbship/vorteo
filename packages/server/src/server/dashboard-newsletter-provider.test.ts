import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { createBrevoNewsletterProvider } from "./dashboard-newsletter-provider.js";

async function fixtureProvider(fetchReport: typeof fetch, providerId?: string) {
  const home = await mkdtemp(path.join(os.tmpdir(), "paseo-newsletter-provider-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const apiKeyFile = path.join(home, "key");
  await writeFile(apiKeyFile, "fixture-key\n", { mode: 0o600 });
  const controller = new AbortController();
  const provider = createBrevoNewsletterProvider({
    apiKeyFile,
    signal: controller.signal,
    providerId,
    now: new Date("2026-12-01T16:00:00Z"),
    fetchReport,
  });
  return { provider, controller };
}

async function drain<T>(entries: AsyncIterable<T>): Promise<T[]> {
  const collected: T[] = [];
  for await (const entry of entries) collected.push(entry);
  return collected;
}

test("discovers all campaign pages and reuses global stats only within their documented window", async () => {
  const requested: string[] = [];
  const { provider } = await fixtureProvider(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://api.brevo.com");
    expect(init).toMatchObject({
      method: "GET",
      headers: { "api-key": "fixture-key" },
      redirect: "error",
    });
    expect(url.searchParams.get("statistics")).toBe("globalStats");
    expect(url.searchParams.get("excludeHtmlContent")).toBe("true");
    const offset = url.searchParams.get("offset");
    const status = url.searchParams.get("status");
    requested.push(url.pathname + (offset ? ":" + offset : "") + (status ? ":" + status : ""));
    if (url.pathname === "/v3/emailCampaigns") {
      expect(url.searchParams.has("type")).toBe(false);
      if (status === "archive") {
        return Response.json({
          count: 2,
          campaigns: [
            { id: 43, name: "Older", status: "archive" },
            { id: 45, name: "Only archived", status: "archive" },
          ],
        });
      }
      expect(status).toBeNull();
      const recent = {
        id: 42,
        name: "Recent",
        status: "sent",
        type: "classic",
        sentDate: "2026-11-30T12:00:00-08:00",
        statistics: {
          globalStats: { sent: 19, uniqueClicks: 5, clickers: 7, complaints: 0, uniqueViews: null },
        },
      };
      const older = {
        id: 43,
        name: "Older",
        status: "sent",
        type: "classic",
        sentDate: "2025-10-01T12:00:00Z",
        statistics: { globalStats: { delivered: 0 } },
      };
      return Response.json({
        count: 3,
        campaigns:
          offset === "0"
            ? [recent, older]
            : [
                {
                  id: 44,
                  name: "Draft",
                  status: "draft",
                  statistics: { globalStats: { delivered: 0 } },
                },
              ],
      });
    }
    expect(url.pathname).toBe("/v3/emailCampaigns/43");
    return Response.json({
      id: 43,
      statistics: { globalStats: { delivered: 11, uniqueViews: 8, unsubscriptions: 1 } },
    });
  });
  expect(await provider.listCampaigns()).toEqual([
    {
      provider: "brevo",
      id: "42",
      name: "Recent",
      status: "sent",
      sentAt: "2026-11-30T20:00:00.000Z",
    },
    {
      provider: "brevo",
      id: "43",
      name: "Older",
      status: "archive",
      sentAt: "2025-10-01T12:00:00.000Z",
    },
    { provider: "brevo", id: "44", name: "Draft", status: "draft" },
    { provider: "brevo", id: "45", name: "Only archived", status: "archive" },
  ]);
  await expect(provider.getCampaignStats("42")).resolves.toEqual({
    sent: 19,
    totalClicks: 7,
    uniqueClicks: 5,
    complaints: 0,
  });
  await expect(
    Promise.all([provider.getCampaignStats("43"), provider.getCampaignStats("43")]),
  ).resolves.toEqual([
    { delivered: 11, uniqueOpens: 8, unsubscribes: 1 },
    { delivered: 11, uniqueOpens: 8, unsubscribes: 1 },
  ]);
  await expect(provider.getCampaignStats("44")).resolves.toEqual({ delivered: 0 });
  expect(requested.toSorted()).toEqual(
    [
      "/v3/emailCampaigns:0",
      "/v3/emailCampaigns:0:archive",
      "/v3/emailCampaigns:2",
      "/v3/emailCampaigns/43",
    ].toSorted(),
  );
});

test("streams a complete list traversal without exposing emails and declines historical signup counts", async () => {
  const offsets: string[] = [];
  const { provider } = await fixtureProvider(async (input) => {
    const url = new URL(String(input));
    expect(url.pathname).toBe("/v3/contacts/lists/2/contacts");
    const offset = url.searchParams.get("offset");
    expect(offset).not.toBeNull();
    offsets.push(offset!);
    return Response.json({
      count: 2,
      contacts:
        offset === "0"
          ? [
              {
                id: 50,
                createdAt: "2026-11-01T00:00:00Z",
                email: "private@example.invalid",
                emailBlacklisted: false,
                attributes: { INTERESTS: "mira", SOURCES: "example.com", FIRSTNAME: "Private" },
              },
            ]
          : [
              {
                id: 51,
                email: "another@example.invalid",
                emailBlacklisted: false,
                listUnsubscribed: [2],
              },
            ],
    });
  });
  await expect(drain(provider.listSubscribers("2"))).resolves.toEqual([
    {
      id: "50",
      eligible: true,
      createdAt: "2026-11-01T00:00:00.000Z",
      attributes: { INTERESTS: "mira", SOURCES: "example.com" },
    },
    { id: "51", eligible: false, attributes: {} },
  ]);
  await expect(provider.getSubscriberGrowth("2")).resolves.toEqual([]);
  expect(offsets).toEqual(["0", "1"]);
});

test("rejects an overlapping contact page instead of returning a partial audience", async () => {
  const { provider } = await fixtureProvider(async () =>
    Response.json({
      count: 2,
      contacts: [{ id: 50, emailBlacklisted: false }],
    }),
  );
  await expect(drain(provider.listSubscribers("2"))).rejects.toThrow(/overlapped/);
});

test("refuses aggregate stats belonging to a different campaign", async () => {
  const { provider } = await fixtureProvider(async () =>
    Response.json({ id: 43, statistics: { globalStats: { delivered: 10 } } }),
  );
  await expect(provider.getCampaignStats("42")).rejects.toThrow(/different campaign/);
});

test("names campaigns and adapter identity with the explicit provider namespace", async () => {
  const { provider } = await fixtureProvider(async (input) => {
    const archived = new URL(String(input)).searchParams.get("status") === "archive";
    return archived
      ? Response.json({ count: 0 })
      : Response.json({ count: 1, campaigns: [{ id: 42, status: "draft", name: "Draft" }] });
  }, "brevo-second-account");
  expect(provider.id).toBe("brevo-second-account");
  await expect(provider.listCampaigns()).resolves.toMatchObject([
    { provider: "brevo-second-account", id: "42" },
  ]);
});

test("rejects a stalled campaign discovery instead of returning a partial list", async () => {
  const { provider } = await fixtureProvider(async (input) => {
    const url = new URL(String(input));
    if (url.searchParams.get("status") === "archive") return Response.json({ count: 0 });
    const offset = url.searchParams.get("offset");
    const campaigns = offset === "0" ? [{ id: 42, status: "draft", name: "Draft" }] : [];
    return Response.json({ count: 2, campaigns });
  });
  await expect(provider.listCampaigns()).rejects.toThrow(/incomplete/);
});

test("allows more than 128 detail reads within the shared deadline", async () => {
  let calls = 0;
  const { provider } = await fixtureProvider(async (input) => {
    calls++;
    const id = new URL(String(input)).pathname.split("/").at(-1);
    return Response.json({ id: Number(id), statistics: { globalStats: { delivered: 1 } } });
  });
  const ids = Array.from({ length: 129 }, (_, index) => String(index + 1));
  const results = await Promise.all(ids.map((id) => provider.getCampaignStats(id)));
  expect(calls).toBe(129);
  expect(results.at(-1)).toEqual({ delivered: 1 });
});

test("passes cancellation through to an active provider request", async () => {
  let reportStarted!: (signal: AbortSignal) => void;
  const started = new Promise<AbortSignal>((resolve) => {
    reportStarted = resolve;
  });
  const { provider, controller } = await fixtureProvider(async (_input, init) => {
    const signal = init?.signal;
    if (!signal) throw new Error("Missing request signal.");
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      reportStarted(signal);
    });
  });
  const discovery = provider.listCampaigns();
  const failed = expect(discovery).rejects.toMatchObject({ name: "AbortError" });
  const requestSignal = await started;
  controller.abort();
  await failed;
  expect(requestSignal.aborted).toBe(true);
});
