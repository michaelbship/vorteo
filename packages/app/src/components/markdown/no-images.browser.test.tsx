import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("expo-router", () => ({
  usePathname: () => "/",
  useLocalSearchParams: () => ({}),
  useGlobalSearchParams: () => ({}),
  router: { push: vi.fn(), replace: vi.fn(), navigate: vi.fn() },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), navigate: vi.fn() }),
}));
vi.mock("@/previews/use-previews", () => ({
  usePreviewsHttpBase: () => null,
}));
vi.mock("@/components/toast-host", () => ({
  ToastHost: () => null,
}));

import { AssistantFileLinkResolverProvider } from "@/assistant-file-links";
import { MarkdownRenderer } from "./renderer";

// The web link renderer draws a workspace audio or video link as an inline player, and an image
// path written in prose as an inline gallery. Text rendered with `noImages` (an Open question's
// why) must get neither. The control renders the same text without `noImages`, so the test fails
// if the player marker stops meaning a player. (This harness does not recognise prose paths as
// links, so the gallery branch is asserted absent but has no positive control here; the source
// side's gallery guard is tested in question-markdown.test.ts.)
const TEXT = "See docs/shot.png and [the clip](clip.mp4).";
const GALLERY = '[aria-label="Image preview"], [aria-label="Image gallery"]';
const PLAYER = '[class*="v-clip"]';

let root: Root | null = null;
let container: HTMLElement | null = null;

afterEach(() => {
  if (root) flushSync(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
});

function mount(noImages: boolean): HTMLElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  flushSync(() =>
    root!.render(
      <QueryClientProvider client={client}>
        <AssistantFileLinkResolverProvider serverId="server-1" workspaceRoot="/workspace">
          <MarkdownRenderer text={TEXT} noImages={noImages} />
        </AssistantFileLinkResolverProvider>
      </QueryClientProvider>,
    ),
  );
  return container;
}

describe("noImages in the web link renderer", () => {
  it("control: without noImages the clip link is a player", async () => {
    const element = mount(false);
    await expect.poll(() => element.querySelector(PLAYER)).not.toBeNull();
  });

  it("with noImages the clip stays a plain link: no player, no gallery, no image", async () => {
    const element = mount(true);
    await expect.poll(() => element.querySelector('a[href*="clip.mp4"]')).not.toBeNull();
    expect(element.querySelector(GALLERY)).toBeNull();
    expect(element.querySelector(PLAYER)).toBeNull();
    expect(element.querySelector("img, video, audio")).toBeNull();
  });
});
