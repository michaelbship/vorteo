import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { ProviderUsage, ProviderUsageView } from "./types";

const { usage } = vi.hoisted(() => ({ usage: { view: null as unknown } }));

vi.mock("expo-router", () => {
  const router = { push: () => undefined, replace: () => undefined, navigate: () => undefined };
  return {
    router,
    useRouter: () => router,
    usePathname: () => "/",
    useLocalSearchParams: () => ({}),
    useGlobalSearchParams: () => ({}),
  };
});
vi.mock("@/usage/hosts", () => ({ useUsageHostId: () => "host" }));
vi.mock("@/usage/setting", () => ({ useUsageSetting: () => ({ enabled: true }) }));
vi.mock("./use-provider-usage", () => ({ useProviderUsage: () => ({ view: usage.view }) }));
vi.mock("./quota-account-list", () => ({ QuotaAccountList: () => null }));
vi.mock("./quota-footer", () => ({ QuotaFooter: () => null }));

import { SidebarFooterQuota } from "./footer-quota";

const fetchedAt = new Date().toISOString();
const resetsAt = new Date(Date.now() + 2 * 24 * 60 * 60_000).toISOString();

function account(providerId: string, displayName: string, remainingPct: number): ProviderUsage {
  return {
    providerId,
    displayName,
    status: "available",
    planLabel: null,
    fetchedAt,
    windows: [
      { id: "weekly", label: "Weekly", usedPct: 100 - remainingPct, remainingPct, resetsAt },
    ],
  };
}

afterEach(() => vi.unstubAllGlobals());

it("names every account and what it has left on hover", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  usage.view = {
    kind: "ready",
    isRefreshing: false,
    payload: {
      requestId: "usage",
      fetchedAt,
      providers: [account("codex-1", "Kitchen", 29), account("claude-1", "Garden", 52)],
    },
  } satisfies ProviderUsageView;
  const container = document.createElement("div");
  container.style.cssText = "position:fixed;bottom:0;left:0;width:320px";
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <SidebarFooterQuota rowWidth={300} identityWidth={80} controlHeight={32} />
      </QueryClientProvider>,
    ),
  );
  await page.getByTestId("sidebar-footer-quota").hover();
  const hover = page.getByTestId("sidebar-footer-quota-tooltip");
  await expect.element(hover).toHaveTextContent(/Kitchen.*29% left.*Garden.*52% left/);
  act(() => root.unmount());
  container.remove();
});
