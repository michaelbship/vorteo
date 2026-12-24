import React, { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalProvider } from "@gorhom/portal";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { THREAD_FOLDER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { buildFolderTree, type FolderViewThread } from "@/folders-view/model/rows";
import { EMPTY_TREE_STATE, type TreeState } from "@/folders-view/model/tree-wire";
import { i18n } from "@/i18n/i18next";
import { TidyDialog } from "./tidy-dialog";

// The sheet's overlay layers belong to the shared component, as in confirm-sheet.browser.test.tsx;
// this suite covers what the tidy dialog draws inside it, and whether it draws at all.
vi.mock("@/components/adaptive-modal-sheet", async () => {
  const actual = await vi.importActual<typeof import("@/components/adaptive-modal-sheet")>(
    "@/components/adaptive-modal-sheet",
  );
  return {
    ...actual,
    AdaptiveModalSheet: ({
      header,
      children,
      footer,
    }: {
      header: { title: string };
      children: React.ReactNode;
      footer: React.ReactNode;
    }) => (
      <div role="dialog" aria-label={header.title}>
        {children}
        {footer}
      </div>
    ),
  };
});

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
});

const mounted: { root: Root; container: HTMLDivElement }[] = [];

function mount(node: ReactElement): Root {
  const container = document.createElement("div");
  // A full-height page, as the picture fixture uses, so the dialog has room to lay out.
  container.style.cssText = "width:100%;height:100vh;display:flex;flex-direction:column";
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(node));
  mounted.push({ root, container });
  return root;
}

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  vi.unstubAllGlobals();
});

const AT = "2026-12-01T00:00:00.000Z";
const treeState: TreeState = {
  ...EMPTY_TREE_STATE,
  treeFolders: {
    kitchen: { id: "kitchen", name: "Oak St Kitchen", parentId: null, createdAt: AT },
  },
  treeOrder: { root: ["folder:kitchen"] },
};
const cabinet: FolderViewThread = {
  serverId: "host",
  id: "cabinet",
  title: "Cabinet measurements",
  labels: { [THREAD_FOLDER_ID_LABEL]: "kitchen" },
  spaceId: null,
  projectKey: null,
  directoryKey: null,
  worktree: false,
  starterId: null,
  archived: false,
};
const tree = buildFolderTree({ tree: treeState, threads: [cabinet] });
const REASON = "Tidy waits for Workshop laptop to come online.";
const ROOT_STYLE = { flex: 1 } as const;
const closed: string[] = [];

function close(): void {
  closed.push("closed");
}

function apply(): "started" {
  return "started";
}

function dialog(complete: boolean): ReactElement {
  return (
    <Providers>
      <TidyDialog
        tree={tree}
        treeState={treeState}
        complete={complete}
        blockedReason={REASON}
        onApply={apply}
        onClose={close}
      />
    </Providers>
  );
}

function Providers({ children }: { children: ReactElement }) {
  return (
    <I18nextProvider i18n={i18n}>
      <GestureHandlerRootView style={ROOT_STYLE}>
        <PortalProvider>
          <BottomSheetModalProvider>{children}</BottomSheetModalProvider>
        </PortalProvider>
      </GestureHandlerRootView>
    </I18nextProvider>
  );
}

it("H2: a tidy dialog opened while tidy cannot decide says why, can be closed, and lists once it can", async () => {
  await page.viewport(1280, 900);
  const root = mount(dialog(false));
  // Opened while a daemon is offline: the dialog is there and says why.
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await expect.element(page.getByText(REASON)).toBeVisible();
  // Tidy can decide now: the folder holding one thread is offered.
  act(() => root.render(dialog(true)));
  await expect.element(page.getByTestId("folder-sidebar-tidy-include-kitchen")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(closed).toEqual(["closed"]);
});
