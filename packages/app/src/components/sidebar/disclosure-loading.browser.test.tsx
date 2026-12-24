import React, { act, useCallback } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { cdp, page } from "vitest/browser";
import { SidebarDisclosureBody } from "./disclosure-body";
import { SyncedLoader } from "@/components/synced-loader";
import { StatusRing } from "@/components/status-ring";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { attendPage } from "@/test/page-attention";

import { PaneProvider, type PaneContextValue } from "@/panels/pane-context";
import { getModifiedWorkspaceKeys, useSetPanelModified } from "@/panels/panel-instance-attributes";
import {
  reconcileRetainedWorkspaceSelections,
  WORKSPACE_DECK_MAX_MOUNTED_WORKSPACES,
} from "@/screens/workspace/workspace-deck-retention";

function LoadingWorkspaces() {
  const active = useRetainedPanelActive();
  return (
    <section aria-label="Workspace activity" data-panel-active={active}>
      <h2>Workspace activity</h2>
      <div data-indicator="spinner">
        <LoadingSpinner color="#5271d5" /> Indexing notes
      </div>
      <div data-indicator="dots">
        <SyncedLoader size={16} color="#5271d5" /> Syncing release checklist
      </div>
      <div data-indicator="status">
        <StatusRing /> Drafting the weekend report
      </div>
    </section>
  );
}

it("pauses animations in a collapsed sidebar disclosure and resumes on re-opening", async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  function renderDisclosure(expanded: boolean) {
    act(() => {
      root.render(
        <SidebarDisclosureBody expanded={expanded}>
          <LoadingWorkspaces />
        </SidebarDisclosureBody>,
      );
    });
  }
  function getActiveAnimations() {
    return Array.from(host.querySelectorAll("[data-indicator]"), (indicator) => {
      return indicator.getAnimations({ subtree: true }).length;
    });
  }

  try {
    await page.viewport(800, 600);
    renderDisclosure(true);
    attendPage();
    await expect.poll(getActiveAnimations).toEqual([1, 9, 1]);

    renderDisclosure(false);
    await expect.poll(getActiveAnimations).toEqual([0, 0, 0]);
    expect(host.querySelector("section")?.getAttribute("data-panel-active")).toBe("true");

    renderDisclosure(true);
    await expect.poll(getActiveAnimations).toEqual([1, 9, 1]);

    const hidden = vi.spyOn(document, "hidden", "get");
    try {
      act(() => {
        hidden.mockReturnValue(true);
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await expect.poll(getActiveAnimations).toEqual([0, 0, 0]);
      act(() => {
        hidden.mockReturnValue(false);
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await expect.poll(getActiveAnimations).toEqual([1, 9, 1]);
    } finally {
      hidden.mockRestore();
    }

    const session = cdp();
    try {
      await session.send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "reduce" }],
      });
      await expect.poll(getActiveAnimations).toEqual([0, 0, 0]);

      await session.send("Emulation.setEmulatedMedia", { features: [] });
      await expect.poll(getActiveAnimations).toEqual([1, 9, 1]);
    } finally {
      await session.send("Emulation.setEmulatedMedia", { features: [] });
    }
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

function EditThenSwitch({
  switchWorkspace,
  captureSetter,
}: {
  switchWorkspace: () => void;
  captureSetter: (setter: (modified: boolean) => void) => void;
}) {
  const setModified = useSetPanelModified();
  const editAndSwitch = useCallback(() => {
    captureSetter(setModified);
    setModified(true);
    switchWorkspace();
  }, [captureSetter, setModified, switchWorkspace]);
  return (
    <button type="button" onClick={editAndSwitch}>
      Edit and switch workspace
    </button>
  );
}

const pane: PaneContextValue = {
  serverId: "host",
  workspaceId: "notes",
  tabId: "outline",
  target: { kind: "plugin", context: "workspace", pluginId: "notes", panelId: "editor" },
  host: "main",
  openTab: () => {},
  openPreferredTarget: () => {},
  closeCurrentTab: () => {},
  retargetCurrentTab: () => {},
  setCurrentTabState: () => {},
  openFileInWorkspace: () => {},
  openImportSheet: () => {},
};

it("protects a panel that reports unsaved work just before workspace eviction", () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const workspace = (workspaceId: string) => ({ serverId: pane.serverId, workspaceId });
  const recentWorkspaceIds = Array.from(
    { length: WORKSPACE_DECK_MAX_MOUNTED_WORKSPACES - 1 },
    (_, index) => `recent-${index + 1}`,
  );
  let selectedWorkspaces: string[] = [];
  function switchWorkspace() {
    selectedWorkspaces = reconcileRetainedWorkspaceSelections({
      currentEntries: [
        ...recentWorkspaceIds.map((id) => ({ selection: workspace(id), inactiveSince: 400 })),
        { selection: workspace(pane.workspaceId), inactiveSince: 0 },
      ],
      activeSelection: workspace("report"),
      modifiedWorkspaceKeys: getModifiedWorkspaceKeys(),
      now: 500,
    }).map(({ selection }) => selection.workspaceId);
  }

  function mountAndEdit(): (modified: boolean) => void {
    let setter = (modified: boolean): void => {
      throw new Error(`Panel did not register an edit before setting modified to ${modified}`);
    };
    act(() =>
      root.render(
        <PaneProvider value={pane}>
          {React.createElement(EditThenSwitch, {
            switchWorkspace,
            captureSetter: (registered) => {
              setter = registered;
            },
          })}
        </PaneProvider>,
      ),
    );
    const button = host.querySelector("button");
    expect(button).not.toBeNull();
    act(() => button?.click());
    return setter;
  }

  try {
    const oldSetter = mountAndEdit();
    expect(selectedWorkspaces).toEqual(["report", ...recentWorkspaceIds, "notes"]);
    act(() => root.render(null));
    act(() => oldSetter(true));
    expect(getModifiedWorkspaceKeys().has("host:notes")).toBe(false);

    mountAndEdit();
    act(() => oldSetter(false));
    expect(getModifiedWorkspaceKeys().has("host:notes")).toBe(true);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
  expect(getModifiedWorkspaceKeys().has("host:notes")).toBe(false);
});
