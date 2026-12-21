import { beforeEach, describe, expect, test } from "vitest";
import { emptySidebarState } from "@getpaseo/protocol/sidebar-state";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { useSidebarFolderStore } from "@/sidebar-folders/store";
import { applyLocalSidebar } from "./local";

beforeEach(() => {
  applyLocalSidebar(emptySidebarState());
});

describe("applyLocalSidebar", () => {
  test("is a no-op when the remote snapshot differs only by explicit false collapsed flags", () => {
    applyLocalSidebar({
      ...emptySidebarState(),
      projectOrder: ["host:srv_local:/work/app"],
      collapsedProjects: { "host:srv_local:/work/collapsed": true },
      collapsedWorkspaceGroups: { "standing:host:srv_local:/work/app": true },
    });

    let orderWrites = 0;
    let viewWrites = 0;
    let collapsedWrites = 0;
    let folderWrites = 0;
    const unsubs = [
      useSidebarOrderStore.subscribe(() => {
        orderWrites += 1;
      }),
      useSidebarViewStore.subscribe(() => {
        viewWrites += 1;
      }),
      useSidebarCollapsedSectionsStore.subscribe(() => {
        collapsedWrites += 1;
      }),
      useSidebarFolderStore.subscribe(() => {
        folderWrites += 1;
      }),
    ];

    try {
      applyLocalSidebar({
        ...emptySidebarState(),
        projectOrder: ["host:srv_local:/work/app"],
        collapsedProjects: {
          "host:srv_local:/work/collapsed": true,
          "host:srv_local:/work/app": false,
          "system:srv_local": false,
        },
        collapsedWorkspaceGroups: {
          "standing:host:srv_local:/work/app": true,
          "factory:host:srv_local:/work/app": false,
        },
      });
    } finally {
      for (const unsub of unsubs) unsub();
    }

    expect(orderWrites).toBe(0);
    expect(viewWrites).toBe(0);
    expect(collapsedWrites).toBe(0);
    expect(folderWrites).toBe(0);
  });
});
