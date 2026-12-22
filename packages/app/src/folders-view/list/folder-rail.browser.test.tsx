import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { SidebarCanExpandContext } from "@/components/sidebar/sidebar-width";
import { FolderRail } from "./folder-rail";

vi.mock("expo-router", () => {
  const router = { push: () => undefined, replace: () => undefined, back: () => undefined };
  return {
    router,
    useRouter: () => router,
    usePathname: () => "/",
    useLocalSearchParams: () => ({}),
    useGlobalSearchParams: () => ({}),
  };
});

const entries = [{ folderId: "kitchen", name: "Kitchen", pinned: false, placeKey: null }];
const placeNames: ReadonlyMap<string, string> = new Map();
const selected: string[] = [];

function select(folderId: string) {
  selected.push(folderId);
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  // App sources compile against the classic JSX runtime, which expects React on the global.
  vi.stubGlobal("React", React);
  selected.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function mountRail(canExpand: boolean) {
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <PortalProvider>
          <SidebarCanExpandContext value={canExpand}>
            <FolderRail
              header={null}
              footer={null}
              entries={entries}
              placeNames={placeNames}
              onSelectFolder={select}
            />
          </SidebarCanExpandContext>
        </PortalProvider>
      </QueryClientProvider>,
    ),
  );
  return page.getByTestId("folder-rail-kitchen");
}

it("a rail folder that cannot open is disabled and says why on hover", async () => {
  const tile = mountRail(false);
  expect(tile.element().getAttribute("aria-disabled")).toBe("true");
  await userEvent.hover(tile);
  await expect
    .poll(() => document.querySelector('[role="tooltip"]')?.textContent)
    .toContain("Widen the window");
  await userEvent.click(tile, { force: true });
  expect(selected).toEqual([]);
});

it("a rail folder opens where the sidebar has room", async () => {
  await userEvent.click(mountRail(true));
  expect(selected).toEqual(["kitchen"]);
});
