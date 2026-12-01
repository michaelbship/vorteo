import { useInstallationProfiles } from "./profiles";
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { InstallationSettingsConflictError, useInstallationSettings } from "./settings";
const owner = vi.hoisted(() => ({ status: "locked" }));
const query = vi.hoisted(() => vi.fn());
const invalidateQueries = vi.hoisted(() => vi.fn());
const setQueryData = vi.hoisted(() => vi.fn());
vi.mock("./owner-access", () => ({ useOwnerAccess: () => owner }));
vi.mock("./policy", () => ({
  readExecutionInstallation: () => ({ installationId: "installation" }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries, setQueryData }),
}));
vi.mock("@/data/query", () => ({ useFetchQuery: query }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
it.each(["locked", "checking"])("disables background settings reads when %s", (status) => {
  owner.status = status;
  query.mockReturnValue({ data: undefined });
  renderHook(() => useInstallationSettings());
  expect(query.mock.lastCall?.[0].enabled).toBe(false);
});
it("enables queries immediately after owner unlock", () => {
  owner.status = "locked";
  query.mockReturnValue({ data: undefined });
  const hook = renderHook(() => useInstallationSettings());
  owner.status = "unlocked";
  hook.rerender();
  expect(query.mock.lastCall?.[0].enabled).toBe(true);
  const refetchInterval = query.mock.lastCall?.[0].refetchInterval;
  expect(typeof refetchInterval).toBe("function");
  expect(
    refetchInterval({
      state: {
        data: {
          version: 1,
          revision: 2,
          settings: { mcp: {} },
          sources: { host: { appliedRevision: 2, pendingRevision: null, error: null } },
        },
      },
    }),
  ).toBe(60_000);
  expect(
    refetchInterval({
      state: {
        data: {
          version: 1,
          revision: 3,
          settings: { mcp: {} },
          sources: { host: { appliedRevision: 2, pendingRevision: 3, error: null } },
        },
      },
    }),
  ).toBe(5_000);
});

it.each(["locked", "checking"])("disables shared profile reads when %s", (status) => {
  owner.status = status;
  query.mockReturnValue({ data: undefined });
  renderHook(() => useInstallationProfiles());
  expect(query.mock.lastCall?.[0].enabled).toBe(false);
});

it("invalidates shared settings immediately when save hits a revision conflict", async () => {
  owner.status = "unlocked";
  query.mockReturnValue({ data: undefined });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 409 })));
  const { result } = renderHook(() => useInstallationSettings());
  await expect(result.current.save({ expectedRevision: 0, settings: {} })).rejects.toBeInstanceOf(
    InstallationSettingsConflictError,
  );
  expect(invalidateQueries).toHaveBeenCalledWith({
    queryKey: ["installation-settings", "installation"],
  });
});
