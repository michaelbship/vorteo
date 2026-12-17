import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useArtifactLinkOpener } from "./artifact-link-context";
import { ArtifactLinkProvider } from "./inline-artifact";
import { previewsQueryKey } from "./use-previews";

const mocks = vi.hoisted(() => ({
  ticket: vi.fn(),
  list: vi.fn(),
  open: vi.fn(),
  cancel: vi.fn(),
  go: vi.fn(),
  error: vi.fn(),
  markSeen: vi.fn(),
  direct: true,
}));

vi.mock("./open-browser", () => ({
  openBrowserLater: () => {
    mocks.open();
    return { go: mocks.go, cancel: mocks.cancel };
  },
}));
vi.mock("@/runtime/host-runtime", () => {
  const client = { previewsAction: mocks.ticket, listPreviews: mocks.list, on: () => () => {} };
  return {
    useHosts: () => [],
    useHostRuntimeClient: () => client,
    useHostRuntimeIsConnected: () => true,
    useHostRuntimeSnapshot: () => ({ activeConnectionId: mocks.direct ? "tcp" : "relay" }),
  };
});
vi.mock("@/stores/download-store", () => ({
  resolveDaemonDownloadTarget: () => (mocks.direct ? { baseUrl: "https://host.example" } : null),
}));
vi.mock("@/stores/session-store", () => {
  const state = {
    sessions: {
      server: {
        serverInfo: { features: { previews: true } },
        agents: new Map(),
        agentDetails: new Map(),
      },
    },
  };
  return { useSessionStore: (select: (value: typeof state) => unknown) => select(state) };
});
vi.mock("@/hooks/use-action-error", () => ({ useReportActionError: () => mocks.error }));
vi.mock("./use-artifact-review", () => ({
  useArtifactReview: () => ({ markSeen: mocks.markSeen }),
}));
vi.mock("./zoom", () => ({
  PreviewZoom: ({ initialVersionId }: { initialVersionId: string }) => initialVersionId,
}));

const versionId = "aBcd_efGh-1234567890";
function Link() {
  const open = useArtifactLinkOpener();
  const click = React.useCallback(() => open?.(versionId), [open]);
  return (
    <button type="button" onClick={click}>
      Open
    </button>
  );
}

it("resolves a newly published version on the first tap and rejects a removed version even when cached", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient();
  const key = previewsQueryKey("server", "thread");
  const empty = { revision: 1, versions: [], variantSets: [] };
  const live = {
    id: versionId,
    kind: "url",
    liveUrl: "https://preview.example/lab.html#trees",
    lineage: "study",
    number: 2,
  };
  const other = { ...live, id: "different-version-01", liveUrl: "https://preview.example/other" };
  const fresh = { ...empty, revision: 2, versions: [other, live] };
  client.setQueryData(key, empty);
  mocks.list.mockResolvedValue(empty);
  mocks.ticket.mockResolvedValueOnce({ gallery: fresh, ticket: "one" }).mockResolvedValueOnce({
    gallery: { ...empty, revision: 3, versions: [other] },
    ticket: "two",
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ArtifactLinkProvider serverId="server" agentId="thread">
            <Link />
          </ArtifactLinkProvider>
        </QueryClientProvider>,
      ),
    );
  try {
    await render();
    const button = container.querySelector("button")!;
    await act(async () => {
      button.click();
      expect(mocks.open).toHaveBeenCalledOnce();
    });
    expect(mocks.ticket).toHaveBeenCalledWith({ kind: "ticket" }, "thread");
    expect(new URLSearchParams(new URL(mocks.go.mock.calls[0][0]).hash.slice(1)).get("next")).toBe(
      live.liveUrl,
    );
    expect(client.getQueryData(key)).toEqual(fresh);
    expect(mocks.error).not.toHaveBeenCalled();
    await act(async () => button.click());
    expect(mocks.cancel).toHaveBeenCalledOnce();
    expect(mocks.error).toHaveBeenCalledOnce();
    expect(mocks.go).toHaveBeenCalledOnce();
    expect(mocks.markSeen).not.toHaveBeenCalled();

    mocks.direct = false;
    const web = { ...live, kind: "web", liveUrl: undefined };
    await render();
    mocks.list.mockClear().mockResolvedValue({ ...empty, revision: 4, versions: [web] });
    await act(async () => button.click());
    expect(mocks.list).toHaveBeenCalledWith("thread");
    await vi.waitFor(() => expect(container.textContent).toContain(versionId));
    expect(mocks.markSeen).toHaveBeenCalledWith(versionId);
    expect(mocks.open).toHaveBeenCalledTimes(2);
    expect(mocks.error).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});
