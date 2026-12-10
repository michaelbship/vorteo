import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { parseAccountOrder, type AccountOrder } from "@getpaseo/protocol/account-order";
import { QuotaAccountList } from "./quota-account-list";
import { quotaAccounts } from "./global-quota";
import type { ProviderUsage, ProviderUsageView } from "./types";

// The real Quotas list and order card against a fake host that stores the
// order with write revisions like the daemon's store. Synthetic accounts, no network.
const fake = vi.hoisted(() => ({
  stored: null as unknown,
  revision: null as number | null,
  writes: [] as { order: unknown; expectedRevision: number | null }[],
}));

vi.mock("expo-router", () => ({
  router: { push: vi.fn(), replace: vi.fn() },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useLocalSearchParams: () => ({}),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => true) }));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: {
      providers: {
        "claude-endgame": {
          extends: "claude",
          label: "Endgame",
          installationAccountId: "11111111-1111-4111-8111-111111111111",
        },
        "claude-personal": {
          extends: "claude",
          label: "Personal",
          installationAccountId: "22222222-2222-4222-8222-222222222222",
        },
        "claude-spare": { extends: "claude", label: "Spare" },
        "gateway-account-studio": {
          extends: "claude",
          label: "Studio gateway",
        },
      },
    },
    isLoading: false,
    patchConfig: vi.fn(),
  }),
}));
const fakeClient = {
  getAccountOrder: async () => ({
    requestId: "r",
    order: fake.stored,
    revision: fake.revision,
    problem: null,
  }),
  setAccountOrder: async (order: unknown, expectedRevision: number | null) => {
    if (expectedRevision !== fake.revision) {
      throw new Error("The account order changed on another device. Reload it and try again.");
    }
    fake.writes.push({ order, expectedRevision });
    fake.stored = order === null ? null : parseAccountOrder(order);
    fake.revision = (fake.revision ?? 0) + 1;
    return {
      requestId: "r",
      order: fake.stored,
      revision: fake.revision,
      problem: null,
    };
  },
};
// Only this leaf hook is replaced: the real read and save logic runs against the fake host.
vi.mock("./use-account-order", async (original) => {
  const real = await original<typeof import("./use-account-order")>();
  return {
    ...real,
    useAccountOrder: (serverId: string | null) =>
      real.useAccountOrderWithClient({
        serverId,
        client: serverId === "demo-host" ? (fakeClient as never) : null,
        connected: serverId === "demo-host",
        supported: serverId === "demo-host",
      }),
  };
});

const SURFACE: React.CSSProperties = {
  background: "#ffffff",
  color: "#111111",
  width: 340,
  padding: 8,
};
const CAPTURES = ".vitest-screenshots/account-order";
let root: Root | undefined;
let container: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.unstubAllGlobals();
});

const now = Date.now();
const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const fetchedAt = at(-1);
function claude(
  providerId: string,
  displayName: string,
  remaining: number,
  resetIn: number,
): ProviderUsage {
  return {
    providerId,
    displayName,
    status: "available",
    planLabel: "Max 20x",
    fetchedAt,
    windows: [
      {
        id: "weekly",
        label: "Weekly",
        usedPct: 100 - remaining,
        remainingPct: remaining,
        resetsAt: at(resetIn),
      },
    ],
  };
}
function usage(providers: ProviderUsage[]): ProviderUsageView {
  return {
    kind: "ready",
    isRefreshing: false,
    payload: { requestId: "fixture", fetchedAt, providers },
  };
}
const healthy = usage([
  claude("claude-endgame", "Endgame", 62, 40 * 60),
  claude("claude-personal", "Personal", 34, 20 * 60),
  claude("claude-spare", "Spare", 1, 3 * 60),
]);
const exhausted = usage([
  claude("claude-endgame", "Endgame", 1, 40 * 60),
  claude("claude-personal", "Personal", 0, 20 * 60),
  claude("claude-spare", "Spare", 0, 3 * 60),
]);

async function render(view: ProviderUsageView, cache: QueryClient) {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(420, 1100);
  if (!container) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  await act(async () => {
    root!.render(
      <QueryClientProvider client={cache}>
        <div style={SURFACE}>
          <QuotaAccountList
            accounts={quotaAccounts(view, now)}
            serverId="demo-host"
            view={view}
            now={now}
          />
        </div>
      </QueryClientProvider>,
    );
  });
}

const checked = (id: string) => page.getByTestId(id).element().getAttribute("aria-checked");
const text = (id: string) => page.getByTestId(id).element().textContent ?? "";

test("owner orders subscriptions in Quotas, saves with the revision, and sees the end of order", async () => {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await render(healthy, cache);

  // 1. Nothing stored: the order is off and seeded with the subscriptions; the gateway waits outside.
  await expect.element(page.getByTestId("account-order-card")).toBeVisible();
  expect(checked("account-order-enabled-off")).toBe("true");
  await expect.element(page.getByTestId("global-quota-best")).toBeVisible();
  expect(text("account-order-outside")).toContain("Studio gateway");
  expect(text("account-order-outside")).toContain("unknown capacity");
  expect(text("account-order-row-claude-spare")).toContain("Out until");
  await page.screenshot({ path: `${CAPTURES}-1-seeded.png` });

  // 2. Personal first, Endgame second, Spare third; order on; ask at the end; add the gateway.
  const rowsText = () =>
    [...container!.querySelectorAll('[data-testid^="account-order-row-"]')].map((node) =>
      node.getAttribute("data-testid"),
    );
  while (rowsText()[0] !== "account-order-row-claude-personal") {
    await page.getByTestId("account-order-up-claude-personal").click();
  }
  while (rowsText()[1] !== "account-order-row-claude-endgame") {
    await page.getByTestId("account-order-up-claude-endgame").click();
  }
  await page.getByTestId("account-order-enabled-on").click();
  await page.getByTestId("account-order-after-last-ask").click();
  await page.getByTestId("account-order-add-gateway-account-studio").click();
  expect(rowsText()).toEqual([
    "account-order-row-claude-personal",
    "account-order-row-claude-endgame",
    "account-order-row-claude-spare",
    "account-order-row-gateway-account-studio",
  ]);
  expect(text("account-order-now")).toBe("Now: Personal");
  expect(text("account-order-next")).toBe("Next: Endgame");
  expect(text("account-order-row-gateway-account-studio")).toContain("unknown capacity");
  expect(page.getByTestId("account-order-marker-gateway-account-studio").query()).toBeNull();
  await page.screenshot({ path: `${CAPTURES}-2-edited.png` });

  // 3. Save: one write at the revision read (none yet), keyed by installation account references.
  await page.getByTestId("account-order-save").click();
  await expect.poll(() => fake.writes.length).toBe(1);
  const saved = fake.writes[0]!.order as AccountOrder;
  expect(fake.writes[0]!.expectedRevision).toBeNull();
  expect(saved).toEqual({
    version: 1,
    enabled: true,
    afterLast: "ask",
    rows: [
      { account: "installation-account/22222222-2222-4222-8222-222222222222" },
      { account: "installation-account/11111111-1111-4111-8111-111111111111" },
      { account: "claude-spare" },
      { account: "gateway-account-studio" },
    ],
  });
  await expect.poll(() => page.getByTestId("account-order-save").query()).toBeNull();
  // Best now gives way to the order's now and next lines.
  await expect.poll(() => page.getByTestId("global-quota-best").query()).toBeNull();
  expect(checked("account-order-enabled-on")).toBe("true");
  await page.screenshot({ path: `${CAPTURES}-3-saved.png` });

  // 4. Another device changes the order; a save from the stale copy is refused and theirs loads.
  fake.stored = {
    ...saved,
    rows: [saved.rows[1], saved.rows[0], saved.rows[2]],
  };
  fake.revision = 2;
  await page.getByTestId("account-order-remove-claude-spare").click();
  await page.getByTestId("account-order-save").click();
  await expect.element(page.getByTestId("account-order-save-error")).toBeVisible();
  expect(text("account-order-save-error")).toContain("changed on another device");
  await expect.poll(() => text("account-order-now")).toBe("Now: Endgame");
  expect(fake.writes.length).toBe(1);
  await page.screenshot({ path: `${CAPTURES}-4-conflict.png` });

  // 5. Every subscription out: no current account, and the card names the end-of-order action.
  fake.stored = saved;
  fake.revision = 3;
  await cache.invalidateQueries();
  await render(exhausted, cache);
  await expect.poll(() => text("account-order-now")).toBe("Now: no account in the order has room");
  expect(text("account-order-next")).toBe("End of order: ask me once what to do");
  // The refusal belonged to the order it reloaded; a later order no longer shows it.
  expect(page.getByTestId("account-order-save-error").query()).toBeNull();
  await page.screenshot({ path: `${CAPTURES}-5-exhausted.png` });
});
