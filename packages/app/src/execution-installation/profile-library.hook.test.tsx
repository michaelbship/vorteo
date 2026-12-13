// @vitest-environment jsdom

import React from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useProfileLibrary } from "./profile-library";

vi.mock("./owner-access", () => ({ useOwnerAccess: () => ({ status: "unlocked" }) }));
vi.mock("./policy", () => ({
  readExecutionInstallation: () => ({ installationId: "6a1d6c52-5a4e-4b8e-9d3a-0c1f2e3d4b5a" }),
}));

const library = {
  version: 2,
  profiles: [{ id: "shared-profile/claude/planner", name: "Planner", provider: "claude" }],
  defaultProfileId: "shared-profile/claude/planner",
  aliases: {},
};

afterEach(() => {
  vi.unstubAllGlobals();
});

// Renders the list query as the Profiles settings page does, so a query option the app's query
// wrapper refuses at render fails here, not in the app (N12).
describe("useProfileLibrary", () => {
  it("renders and reads the shared list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              version: 1,
              revision: 4,
              sources: {},
              providers: {},
              profileLibrary: library,
            }),
            { status: 200 },
          ),
      ),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result, unmount } = renderHook(() => useProfileLibrary(), { wrapper });
    await waitFor(() =>
      expect(result.current.library?.defaultProfileId).toBe(library.defaultProfileId),
    );
    expect(result.current.revision).toBe(4);
    unmount();
    client.clear();
  });

  it("keeps the saved revision when a read that left before the save answers after it", async () => {
    const snapshot = (revision: number) =>
      new Response(
        JSON.stringify({
          version: 1,
          revision,
          sources: {},
          providers: {},
          profileLibrary: library,
        }),
        { status: 200 },
      );
    let releaseSlowRead: (() => void) | undefined;
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/profiles/library")) return snapshot(6);
        reads += 1;
        if (reads === 1) return snapshot(5);
        // The second read is still on its way when the save lands, and then answers late.
        await new Promise<void>((resolve) => {
          releaseSlowRead = resolve;
        });
        return snapshot(5);
      }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result, unmount } = renderHook(() => useProfileLibrary(), { wrapper });
    await waitFor(() => expect(result.current.revision).toBe(5));
    void client.refetchQueries({ queryKey: ["installation-profile-library"] });
    await waitFor(() => expect(releaseSlowRead).toBeDefined());
    await result.current.save(5, library as never);
    releaseSlowRead?.();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.revision).toBe(6);
    unmount();
    client.clear();
  });
});
