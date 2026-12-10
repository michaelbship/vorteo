// @vitest-environment jsdom

import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { useLastUsedProfile } from "./last-used-profile";

const items = vi.hoisted(() => new Map<string, string>());
vi.mock("@/storage/app-storage", () => ({
  default: {
    getItem: async (key: string) => items.get(key) ?? null,
    setItem: async (key: string, value: string) => void items.set(key, value),
    removeItem: async (key: string) => void items.delete(key),
  },
}));

// Renders the hook as the new-thread screen does, so a query option the app's query wrapper
// refuses at render (it throws for a non-finite staleTimeMs) fails here, not in the app.
describe("useLastUsedProfile", () => {
  it("renders, reads nothing at first, and remembers a launched profile", async () => {
    items.clear();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useLastUsedProfile(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.lastUsed).toEqual({ version: 1 });
    await act(() => result.current.remember("shared-profile/claude/planner", "claude"));
    await waitFor(() =>
      expect(result.current.lastUsed?.overall).toBe("shared-profile/claude/planner"),
    );
  });
});
