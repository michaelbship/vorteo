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
});
