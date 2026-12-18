import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { page } from "vitest/browser";
import { expect, it, vi } from "vitest";
import {
  AttachmentLightbox,
  type LightboxImage,
  type ImageLightboxSource,
} from "@/components/attachment-lightbox";
import { PublishedImages } from "./published-images.web";
import { useServiceWindow } from "./service-window";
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
  external: vi.fn(),
  workspaces: new Map(),
}));

vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: mocks.external }));
vi.mock("./snapshot-frame", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./snapshot-frame")>();
  return {
    ...actual,
    SnapshotFrame: (props: React.ComponentProps<typeof actual.SnapshotFrame>) => (
      // Keep the browser offline while exercising real sandbox and toolbar behavior.
      <actual.SnapshotFrame {...props} src={props.kind === "url" ? "about:blank" : props.src} />
    ),
  };
});

vi.mock("./model", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./model")>();
  return {
    ...actual,
    thumbnailUrl: (base: string, id: string) =>
      base === "fixture"
        ? "data:image/svg+xml," +
          encodeURIComponent(
            `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><title>${id}</title><rect width="100%" height="100%" fill="green"/></svg>`,
          )
        : actual.thumbnailUrl(base, id),
  };
});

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
        workspaces: mocks.workspaces,
        agentDetails: new Map(),
      },
    },
  };
  return {
    useSessionStore: Object.assign((select: (value: typeof state) => unknown) => select(state), {
      getState: () => state,
    }),
  };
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
    mocks.direct = true;
    await render();
    mocks.list.mockClear().mockResolvedValue({ ...empty, revision: 5, versions: [web] });
    await act(async () => button.click());
    expect(mocks.list).toHaveBeenCalledWith("thread");
    expect(mocks.open).toHaveBeenCalledTimes(2);
    expect(mocks.error).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

function webFixture() {
  const newest = {
    id: versionId,
    kind: "web" as const,
    number: 2,
    title: "Design review",
    lineage: "demo",
    createdAt: new Date().toISOString(),
    agentId: "thread",
    sizeBytes: 1,
    hasThumbnail: false,
    approved: false,
    rating: null,
    annotations: [],
  };
  const prior = { ...newest, id: "previous-version-000", number: 1 };
  const lineage = { lineage: "demo", newest, versions: [newest, prior] };
  const actions = {
    canAct: true,
    pending: false,
    pendingKind: undefined,
    act: vi.fn(),
    openInBrowser: vi.fn(),
  };
  const close = vi.fn();
  const root = createRoot(document.createElement("div"));
  const metrics = {
    frame: { x: 0, y: 0, width: 1280, height: 800 },
    insets: { top: 0, left: 0, bottom: 0, right: 0 },
  };
  return { root, metrics, actions, newest, prior, lineage, close };
}

it("keeps a sandboxed page mounted as review controls move and compare versions", async () => {
  const { PreviewZoom } = await vi.importActual<typeof import("./zoom")>("./zoom");
  const { root, metrics, actions, newest, prior, lineage, close } = webFixture();
  const click = async (name: string) => page.getByRole("button", { name, exact: true }).click();
  try {
    await page.viewport(1280, 800);
    root.render(
      <SafeAreaProvider initialMetrics={metrics}>
        <PreviewZoom
          serverId="server"
          lineage={lineage}
          httpBase={location.origin}
          actions={actions}
          onClose={close}
        />
      </SafeAreaProvider>,
    );
    const primary = page.getByTestId(`preview-frame-${newest.id}`);
    await expect.element(primary).toBeVisible();
    const frame = primary.element() as HTMLIFrameElement;
    expect(frame.sandbox.contains("allow-same-origin")).toBe(false);
    expect(frame.sandbox.contains("allow-scripts")).toBe(true);
    const browsingContext = frame.contentWindow;
    await click("More");
    await page.getByTestId("preview-dismiss-review").click({ position: { x: 24, y: 300 } });
    await expect.element(page.getByTestId("preview-review")).not.toBeInTheDocument();
    await click("More");
    await click("Compare");
    await expect.element(page.getByTestId(`preview-frame-${prior.id}`)).toBeVisible();
    await click("Move toolbar to bottom left");
    await page.viewport(390, 844);
    await click("More");
    await click("Stop comparing");
    await click("More");
    expect(primary.element()).toBe(frame);
    expect(frame.contentWindow).toBe(browsingContext);
    await click("Open in browser");
    expect(actions.openInBrowser).toHaveBeenCalledWith(newest.id);
    await click("Close preview");
    expect(close).toHaveBeenCalledOnce();
  } finally {
    root.unmount();
  }
});

it("opens a registered route, keeps the browser escape and closes when the service disappears", async () => {
  const origin = "https://lab.example.ts.net:32791";
  const route = origin + "/study?track=one#ridge";
  mocks.workspaces.set("a", {
    id: "a",
    scripts: [
      {
        type: "service",
        scriptName: "study",
        lifecycle: "running",
        preview: { origin, state: "ready" },
      },
    ],
  });
  const { root, metrics } = webFixture();
  function Service() {
    const { tryOpen, viewer } = useServiceWindow("server", "a");
    React.useEffect(() => {
      tryOpen(route);
    }, [tryOpen]);
    return viewer;
  }
  const render = () =>
    root.render(
      <SafeAreaProvider initialMetrics={metrics}>
        <Service />
      </SafeAreaProvider>,
    );
  try {
    render();
    const frame = page.getByTestId("live-service-frame");
    await expect.element(frame).toBeVisible();
    expect((frame.element() as HTMLIFrameElement).sandbox.contains("allow-same-origin")).toBe(
      false,
    );
    await page.getByTestId("preview-open-browser").click();
    expect(mocks.external).toHaveBeenCalledWith(route);
    mocks.workspaces.clear();
    render();
    await expect.element(frame).not.toBeInTheDocument();
  } finally {
    mocks.workspaces.clear();
    root.unmount();
  }
});

it("expands the clicked publication and swipes in gallery order before measurement", async () => {
  const { newest, metrics, close } = webFixture();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const buildImage = (name: string) => ({
    ...newest,
    kind: "image" as const,
    entry: name + ".svg",
    title: name,
    id: name,
    hasThumbnail: true,
  });
  const versions = [buildImage("one"), buildImage("two"), buildImage("three")];
  const expand = vi.fn();
  try {
    root.render(
      <PublishedImages base="fixture" versions={versions} expand={expand} openOriginal={vi.fn()} />,
    );
    await page.getByRole("button", { name: "Next image" }).click();
    const button = page.getByRole("button", { name: "Expand two.svg" });
    await expect.element(button).toBeEnabled();
    await button.click();
    const [uri, images] = expand.mock.calls[0];
    expect(images.map((image: { fileName: string }) => image.fileName)).toEqual([
      "one.svg",
      "two.svg",
      "three.svg",
    ]);
    expect(uri).toBe(images[1].uri);
    expect(uri).not.toBe(images[0].uri);
    // Reproduce a first swipe before the browser reports the canvas size.
    const observe = ResizeObserver.prototype.observe;
    const measurements = vi
      .spyOn(ResizeObserver.prototype, "observe")
      .mockImplementation(function (this: ResizeObserver, target, options) {
        if (target.getAttribute("data-testid") !== "attachment-lightbox-canvas") {
          observe.call(this, target, options);
        }
      });
    const canvas = page.getByTestId("attachment-lightbox-canvas");
    try {
      const source = gallerySource(uri, images);
      root.render(
        <SafeAreaProvider initialMetrics={metrics}>
          <AttachmentLightbox source={source} onClose={close} />
        </SafeAreaProvider>,
      );
      await expect.element(canvas).toBeVisible();
    } finally {
      measurements.mockRestore();
    }
    const first = canvas.element();
    const currentImage = () => canvas.element().querySelector("img")?.getAttribute("src");
    const swipe = (element: Element, id: number, type: string, clientX: number) =>
      element.dispatchEvent(
        new PointerEvent(type, {
          pointerId: id,
          pointerType: "touch",
          clientX,
          clientY: 100,
          bubbles: true,
        }),
      );
    // Synthetic pointer events have no hardware capture slot.
    vi.spyOn(first, "setPointerCapture").mockImplementation(() => {});
    await act(async () => {
      swipe(first, 1, "pointerdown", 260);
      swipe(first, 2, "pointerdown", 160);
      swipe(first, 2, "pointerup", 160);
      swipe(first, 1, "pointerup", 100);
    });
    expect(canvas.element()).toBe(first);
    swipe(first, 3, "pointerdown", 260);
    swipe(first, 3, "pointermove", 120);
    swipe(first, 3, "pointerup", 100);
    await vi.waitFor(() => expect(currentImage()).toBe(images[2].uri));
    await page.getByTestId("attachment-lightbox-next").click();
    await vi.waitFor(() => expect(currentImage()).toBe(images[0].uri));
    await page.getByTestId("attachment-lightbox-close").click();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    root.unmount();
    container.remove();
  }
});

function gallerySource(uri: string, gallery: LightboxImage[]): ImageLightboxSource {
  return { type: "uri", uri, gallery };
}
