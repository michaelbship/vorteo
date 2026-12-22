import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import { i18n } from "@/i18n/i18next";
import { useQuotaHoldSummary } from "./use-quota-hold-summary";
import type { UsageLimitHoldSummary } from "./model";

beforeEach(async () => {
  vi.stubGlobal("React", React);
  // The summary's words come from the translation tables.
  await i18n.changeLanguage("en");
});

function Probe({
  serverId,
  provider,
  resetsAt,
  enabled = true,
  seen,
}: {
  serverId: string | undefined;
  provider?: string;
  resetsAt?: string;
  enabled?: boolean;
  seen: Array<UsageLimitHoldSummary | null>;
}) {
  const summary = useQuotaHoldSummary({
    serverId,
    quotaHold: { ...(provider ? { provider } : {}), ...(resetsAt ? { resetsAt } : {}) },
    enabled,
  });
  seen.push(summary);
  return <div data-testid="probe">{summary?.description ?? ""}</div>;
}

describe("useQuotaHoldSummary", () => {
  it("falls back safely outside a QueryClientProvider", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const seen: Array<UsageLimitHoldSummary | null> = [];
    try {
      act(() => root.render(<Probe serverId="srv-1" provider="claude" seen={seen} />));
      expect(seen.at(-1)?.heading).toBeTruthy();
      expect(seen.at(-1)?.description).toBeTruthy();
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it("reads cached provider labels and reactively updates when providersSnapshot arrives without fetching", () => {
    const queryClient = new QueryClient();
    const fetchSpy = vi.spyOn(queryClient, "fetchQuery");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const seen: Array<UsageLimitHoldSummary | null> = [];
    try {
      act(() =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <Probe serverId="srv-1" provider="claude-pro" seen={seen} />
          </QueryClientProvider>,
        ),
      );

      // Until the snapshot names the account, the summary cannot.
      expect(seen.at(-1)?.description).not.toContain("Claude Pro");
      expect(fetchSpy).not.toHaveBeenCalled();

      act(() => {
        queryClient.setQueryData(providersSnapshotQueryKey("srv-1", null), {
          entries: [{ provider: "claude-pro", label: "Claude Pro" }],
        });
      });

      expect(seen.at(-1)?.description).toContain("Claude Pro");
      expect(container.querySelector('[data-testid="probe"]')?.textContent).toContain("Claude Pro");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
