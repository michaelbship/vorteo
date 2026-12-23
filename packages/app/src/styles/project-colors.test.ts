import { describe, expect, it, vi } from "vitest";
import { UnistylesRuntime } from "react-native-unistyles";
import { createProjectViewKey } from "@/projects/workspace-structure";
import { normalizeProjectDescriptor, normalizeWorkspaceDescriptor } from "@/stores/session-store";
import { darkTheme } from "@/styles/theme";
import {
  PRIMARY_PROJECT_COLOR_COUNT,
  PROJECT_COLOR_NAMES,
  assignProjectColorsInRingOrder,
  buildProjectColorSnapshotFromSessions,
  deriveProjectColorName,
  mergePersistedProjectColor,
  parseProjectColorSnapshot,
  readThemeUsesColorProjectIcons,
  type ProjectColorSessionInput,
} from "./project-colors";

describe("20-colour project badge palette", () => {
  it("assigns 20 unique fallback colours in ring order before repeating", () => {
    const keys = Array.from({ length: 20 }, (_, idx) => `project-${String(idx).padStart(2, "0")}`);
    const assigned = assignProjectColorsInRingOrder(keys);
    expect(new Set(assigned.values()).size).toBe(20);
    expect(assigned.get("project-00")).toBe("blue");
    expect(assigned.get("project-10")).toBe("brown");
    expect(assigned.get("project-19")).toBe("ice");
  });

  it("prefers owner-chosen persisted colour over automatic and tolerates unknown future names", () => {
    const auto = { name: "blue", chosen: false };
    const chosen = { name: "brown", chosen: true };
    const future = { name: "ultraviolet-future", chosen: true };

    expect(mergePersistedProjectColor(auto, chosen)).toEqual(chosen);
    expect(mergePersistedProjectColor(chosen, auto)).toEqual(chosen);
    expect(mergePersistedProjectColor(auto, future)).toEqual(auto);
    expect(mergePersistedProjectColor(null, future)).toBeNull();
  });

  it("keeps key-only fallback colours strictly inside the 10 vivid primaries and invariant across reloads", () => {
    const primarySet = new Set<string>(PROJECT_COLOR_NAMES.slice(0, PRIMARY_PROJECT_COLOR_COUNT));
    for (let idx = 0; idx < 200; idx += 1) {
      const key = `project:redwood-${idx}`;
      const first = deriveProjectColorName(key);
      const second = deriveProjectColorName(key);
      expect(first).toBe(second);
      expect(primarySet.has(first), `${key} -> ${first}`).toBe(true);
    }
  });

  it("resolves persisted colours deterministically regardless of host connect order and across view-key aliases", () => {
    const sharedRoot = "/srv/projects";
    const hostProject = normalizeProjectDescriptor({
      projectId: "proj-host-1",
      projectKey: "project:local-b",
      projectDisplayName: "Redwood Homes",
      projectCustomName: null,
      projectColor: { name: "magenta", chosen: false },
      projectRootPath: `${sharedRoot}/redwood`,
      projectKind: "directory",
    });
    const devProject = normalizeProjectDescriptor({
      projectId: "proj-dev-1",
      projectKey: "project:local-a",
      projectDisplayName: "Redwood Homes",
      projectCustomName: null,
      projectColor: { name: "yellow", chosen: false },
      projectRootPath: `${sharedRoot}/redwood`,
      projectKind: "directory",
    });
    const hostWorkspace = normalizeWorkspaceDescriptor({
      id: "ws-1",
      projectId: "proj-host-1",
      projectDisplayName: "Redwood Homes",
      projectCustomName: null,
      projectCustomIconRevision: null,
      projectColor: { name: "magenta", chosen: false },
      projectRootPath: `${sharedRoot}/redwood`,
      workspaceDirectory: `${sharedRoot}/redwood`,
      projectKind: "directory",
      workspaceKind: "directory",
      name: "main",
      title: null,
      pinnedAt: null,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    });

    const hostSession: ProjectColorSessionInput = {
      serverId: "srv-host",
      serverInfo: { projectsRoot: sharedRoot, features: { projectsRoot: true } },
      projects: new Map([[hostProject.projectId, hostProject]]),
      workspaces: new Map([[hostWorkspace.id, hostWorkspace]]),
    };
    const devSession: ProjectColorSessionInput = {
      serverId: "srv-dev",
      serverInfo: { projectsRoot: sharedRoot, features: { projectsRoot: true } },
      projects: new Map([[devProject.projectId, devProject]]),
      workspaces: new Map(),
    };

    const hostFirst = buildProjectColorSnapshotFromSessions([hostSession, devSession]);
    const devFirst = buildProjectColorSnapshotFromSessions([devSession, hostSession]);
    expect(hostFirst).toEqual(devFirst);

    const parsed = parseProjectColorSnapshot(hostFirst);
    // Merged shared-folder key (`project:local-a`), raw host equivalence key, placement key, and
    // raw projectId all resolve to the exact same canonical colour across hosts.
    expect(parsed.get("project:local-a")?.colorName).toBe("yellow");
    expect(parsed.get("project:local-b")?.colorName).toBe("yellow");
    expect(
      parsed.get(
        createProjectViewKey({
          kind: "placement",
          serverId: "srv-host",
          projectId: "proj-host-1",
        }),
      )?.colorName,
    ).toBe("yellow");
    expect(parsed.get("proj-host-1")?.colorName).toBe("yellow");

    // Owner-chosen colour on either host beats automatic across every alias (including Dev's raw projectId).
    const chosenHostProject = {
      ...hostProject,
      projectColor: { name: "orange", chosen: true },
    };
    const chosenSnapshot = parseProjectColorSnapshot(
      buildProjectColorSnapshotFromSessions([
        devSession,
        {
          ...hostSession,
          projects: new Map([[chosenHostProject.projectId, chosenHostProject]]),
        },
      ]),
    );
    expect(chosenSnapshot.get("project:local-a")).toEqual({
      colorName: "orange",
      chosen: true,
    });
    expect(chosenSnapshot.get("proj-dev-1")).toEqual({
      colorName: "orange",
      chosen: true,
    });
  });

  it("preserves exact persisted colours (including chosen orange/blue) even when extra placement keys exist", () => {
    const projects = new Map(
      [
        {
          projectId: "prj-redwood",
          projectKey: "remote:github.com/org/redwood",
          projectDisplayName: "Redwood",
          projectColor: { name: "blue", chosen: true },
          projectRootPath: "/projects/redwood",
        },
        {
          projectId: "prj-maple",
          projectKey: "remote:github.com/org/maple",
          projectDisplayName: "Maple",
          projectColor: { name: "orange", chosen: true },
          projectRootPath: "/projects/maple",
        },
        {
          projectId: "prj-cedar",
          projectKey: "remote:github.com/org/cedar",
          projectDisplayName: "Cedar",
          projectColor: { name: "cyan", chosen: false },
          projectRootPath: "/projects/cedar",
        },
        {
          projectId: "prj-app",
          projectKey: "remote:github.com/acme/app",
          projectDisplayName: "App development",
          projectColor: { name: "blue", chosen: false },
          projectRootPath: "/projects/vorteo",
        },
        {
          projectId: "prj-birch",
          projectKey: "project:birch",
          projectDisplayName: "Birch",
          projectColor: { name: "yellow", chosen: false },
          projectRootPath: "/projects/birch",
        },
      ].map((entry) => [
        entry.projectId,
        normalizeProjectDescriptor({
          ...entry,
          projectCustomName: null,
          projectKind: "git",
        }),
      ]),
    );

    const snapshot = parseProjectColorSnapshot(
      buildProjectColorSnapshotFromSessions([
        {
          serverId: "srv-host",
          projects,
          workspaces: new Map(),
        },
      ]),
    );

    expect(snapshot.get("remote:github.com/org/maple")).toEqual({
      colorName: "orange",
      chosen: true,
    });
    expect(snapshot.get("remote:github.com/org/redwood")).toEqual({
      colorName: "blue",
      chosen: true,
    });
    expect(snapshot.get("remote:github.com/acme/app")).toEqual({
      colorName: "blue",
      chosen: false,
    });
    expect(snapshot.get("remote:github.com/org/cedar")).toEqual({
      colorName: "cyan",
      chosen: false,
    });
    expect(snapshot.get("project:birch")).toEqual({
      colorName: "yellow",
      chosen: false,
    });
  });

  it("uses neutral project icons in classic themes and coloured icons when a theme sets artworkFilter to none", () => {
    const themeNameSpy = vi.spyOn(UnistylesRuntime, "themeName", "get").mockReturnValue("dark");
    const getThemeSpy = vi.spyOn(UnistylesRuntime, "getTheme").mockReturnValue(darkTheme);
    try {
      expect(readThemeUsesColorProjectIcons()).toBe(false);
      getThemeSpy.mockReturnValue({
        ...darkTheme,
        colors: { ...darkTheme.colors, artworkFilter: "none" },
      });
      expect(readThemeUsesColorProjectIcons()).toBe(true);
    } finally {
      getThemeSpy.mockRestore();
      themeNameSpy.mockRestore();
    }
  });
});
