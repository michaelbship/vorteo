import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { planProjectSync, type ProjectSyncHost } from "./execution-installation/project-sync.js";
import {
  PROJECT_COLOR_NEUTRAL,
  PROJECT_COLOR_RING_NAMES,
  isAllowedProjectColor,
  normalizeProjectColorInput,
  pickNextProjectColor,
  planAutoColorReassignmentsForClaim,
  planAutoColorReassignmentsForStartup,
} from "./project-color-ring.js";
import {
  FileBackedProjectRegistry,
  createPersistedProjectRecord,
  resolveProjectColorPayload,
} from "./workspace-registry.js";

const logger = pino({ level: "silent" });
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vorteo-project-colors-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})),
  );
});

describe("20-colour project ring assignment", () => {
  it("defines 20 unique ring colours in canonical order and accepts neutral", () => {
    expect(PROJECT_COLOR_RING_NAMES).toHaveLength(20);
    expect(new Set(PROJECT_COLOR_RING_NAMES).size).toBe(20);
    expect(PROJECT_COLOR_RING_NAMES.slice(0, 10)).toEqual([
      "blue",
      "yellow",
      "cyan",
      "green",
      "magenta",
      "violet",
      "pink",
      "lime",
      "orange",
      "red",
    ]);
    expect(PROJECT_COLOR_RING_NAMES.slice(10)).toEqual([
      "brown",
      "mint",
      "wine",
      "navy",
      "sand",
      "forest",
      "lavender",
      "olive",
      "plum",
      "ice",
    ]);
    expect(isAllowedProjectColor(PROJECT_COLOR_NEUTRAL)).toBe(true);
    expect(isAllowedProjectColor("invalid-hue")).toBe(false);
    expect(normalizeProjectColorInput("  BLUE ")).toBe("blue");
    expect(normalizeProjectColorInput("   ")).toBeNull();
    expect(normalizeProjectColorInput(null)).toBeNull();
  });

  it("assigns all 20 ring colours before reusing and avoids matching the latest project on wrap", () => {
    const projects: Array<{ projectId: string; color: string; createdAt: string }> = [];
    for (let index = 0; index < 20; index += 1) {
      const next = pickNextProjectColor(projects);
      expect(next).toBe(PROJECT_COLOR_RING_NAMES[index]);
      projects.push({
        projectId: `prj_${index}`,
        color: next,
        createdAt: new Date(1_700_000_000_000 + index * 1000).toISOString(),
      });
    }
    // 21st project wraps to least-used (count 1) and avoids latest ("ice").
    const twentyFirst = pickNextProjectColor(projects);
    expect(twentyFirst).toBe("blue");

    // If the most recently created project already holds "blue", wrap skips "blue" to "yellow".
    projects.push({
      projectId: "prj_20",
      color: "blue",
      createdAt: new Date(1_700_000_030_000).toISOString(),
    });
    const allHaveAtLeastTwo = PROJECT_COLOR_RING_NAMES.map((color, idx) => ({
      projectId: `prj_b_${idx}`,
      color,
      // Make "blue" the latest project.
      createdAt: new Date(
        color === "blue" ? 1_700_000_999_000 : 1_700_000_000_000 + idx * 1000,
      ).toISOString(),
    }));
    expect(pickNextProjectColor(allHaveAtLeastTwo)).toBe("yellow");
  });

  it("auto-assigns colours on creation and backfills legacy records in createdAt order", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, "projects.json");
    const legacy = [
      createPersistedProjectRecord({
        projectId: "prj_newer",
        rootPath: "/projects/beta",
        kind: "git",
        displayName: "Beta",
        createdAt: "2026-12-02T00:00:00.000Z",
        updatedAt: "2026-12-02T00:00:00.000Z",
      }),
      createPersistedProjectRecord({
        projectId: "prj_older",
        rootPath: "/projects/alpha",
        kind: "git",
        displayName: "Alpha",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      }),
      createPersistedProjectRecord({
        projectId: "prj_archived",
        rootPath: "/projects/old",
        kind: "git",
        displayName: "Old",
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T00:00:00.000Z",
        archivedAt: "2026-11-10T00:00:00.000Z",
      }),
    ];
    await writeFile(filePath, JSON.stringify(legacy), "utf8");

    const registry = new FileBackedProjectRegistry(filePath, logger);
    await registry.initialize();

    const older = await registry.get("prj_older");
    const newer = await registry.get("prj_newer");
    const archived = await registry.get("prj_archived");
    expect(resolveProjectColorPayload(older)).toEqual({ name: "blue", chosen: false });
    expect(resolveProjectColorPayload(newer)).toEqual({ name: "yellow", chosen: false });
    expect(resolveProjectColorPayload(archived)).toBeNull();

    const third = await registry.getOrCreateActiveByRoot({
      rootPath: "/projects/gamma",
      kind: "git",
      displayName: "Gamma",
      timestamp: "2026-12-03T00:00:00.000Z",
    });
    expect(resolveProjectColorPayload(third)).toEqual({ name: "cyan", chosen: false });
  });

  it("synchronizes project colours across Host and Dev while staying silent for older daemons", () => {
    const baseEntry = {
      projectKey: "project:alpha",
      projectKeyPinned: true,
      rootPath: "/projects/alpha",
      logicalRootPath: "/projects/alpha",
      kind: "git" as const,
      displayName: "Alpha",
      customName: null,
      archived: false,
      system: false,
      factory: false,
      createdAt: "2026-12-01T00:00:00.000Z",
    };

    // Owner-chosen colour on Dev wins over automatic colour on Host.
    const hosts: ProjectSyncHost[] = [
      {
        kind: "host",
        projectsRoot: "/projects",
        projects: [{ ...baseEntry, projectId: "prj_h", color: { name: "blue", chosen: false } }],
      },
      {
        kind: "dev",
        projectsRoot: "/projects",
        projects: [{ ...baseEntry, projectId: "prj_d", color: { name: "brown", chosen: true } }],
      },
    ];
    const planned = planProjectSync(hosts);
    expect(planned.get("host")).toEqual([
      { kind: "set_color", projectId: "prj_h", color: { name: "brown", chosen: true } },
    ]);
    expect(planned.get("dev")).toEqual([]);

    // Older Dev daemon omits `color` entirely -> zero set_color emitted.
    const legacyHosts: ProjectSyncHost[] = [
      {
        kind: "host",
        projectsRoot: "/projects",
        projects: [{ ...baseEntry, projectId: "prj_h", color: { name: "brown", chosen: true } }],
      },
      {
        kind: "dev",
        projectsRoot: "/projects",
        projects: [{ ...baseEntry, projectId: "prj_d" }],
      },
    ];
    const legacyPlanned = planProjectSync(legacyHosts);
    expect(legacyPlanned.get("host")).toEqual([]);
    expect(legacyPlanned.get("dev")).toEqual([]);
  });

  it("moves colliding auto-assigned projects off an owner-chosen colour without touching other chosen projects", () => {
    const projects = [
      {
        projectId: "prj_vorteo",
        color: "blue",
        colorChosen: false,
        createdAt: "2026-12-01T00:00:00.000Z",
      },
      {
        projectId: "prj_harbor",
        color: "yellow",
        colorChosen: false,
        createdAt: "2026-12-02T00:00:00.000Z",
      },
      {
        projectId: "prj_garden",
        color: "cyan",
        colorChosen: false,
        createdAt: "2026-12-03T00:00:00.000Z",
      },
      {
        projectId: "prj_system",
        color: "magenta",
        colorChosen: false,
        createdAt: "2026-12-04T00:00:00.000Z",
      },
      {
        projectId: "prj_meadow",
        color: "orange",
        colorChosen: true,
        createdAt: "2026-12-05T00:00:00.000Z",
      },
      {
        projectId: "prj_orchard",
        color: "violet",
        colorChosen: false,
        createdAt: "2026-12-06T00:00:00.000Z",
      },
    ];

    // Owner picks blue for Orchard -> Vorteo (auto blue) moves to next unused primary ("green").
    expect(planAutoColorReassignmentsForClaim(projects, "prj_orchard", "blue")).toEqual([
      { projectId: "prj_vorteo", nextColor: "green" },
    ]);

    // Picking an owner-chosen colour (orange) never moves Meadow (colorChosen: true).
    expect(planAutoColorReassignmentsForClaim(projects, "prj_orchard", "orange")).toEqual([]);

    // Picking neutral never moves any chromatic project.
    expect(
      planAutoColorReassignmentsForClaim(projects, "prj_orchard", PROJECT_COLOR_NEUTRAL),
    ).toEqual([]);
  });

  it("self-heals persisted auto vs owner-chosen colour collisions on startup initialize()", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, "projects.json");
    const persisted = [
      createPersistedProjectRecord({
        projectId: "prj_vorteo",
        rootPath: "/projects/vorteo",
        kind: "git",
        displayName: "Vorteo dev",
        color: "blue",
        colorChosen: false,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      }),
      createPersistedProjectRecord({
        projectId: "prj_harbor",
        rootPath: "/projects/harbor",
        kind: "non_git",
        displayName: "Harbor",
        color: "yellow",
        colorChosen: false,
        createdAt: "2026-12-02T00:00:00.000Z",
        updatedAt: "2026-12-02T00:00:00.000Z",
      }),
      createPersistedProjectRecord({
        projectId: "prj_garden",
        rootPath: "/projects/garden",
        kind: "git",
        displayName: "Garden",
        color: "cyan",
        colorChosen: false,
        createdAt: "2026-12-03T00:00:00.000Z",
        updatedAt: "2026-12-03T00:00:00.000Z",
      }),
      createPersistedProjectRecord({
        projectId: "prj_orchard",
        rootPath: "/projects/orchard",
        kind: "git",
        displayName: "Orchard",
        color: "blue",
        colorChosen: true,
        createdAt: "2026-12-04T00:00:00.000Z",
        updatedAt: "2026-12-04T00:00:00.000Z",
      }),
    ];
    await writeFile(filePath, JSON.stringify(persisted), "utf8");

    expect(planAutoColorReassignmentsForStartup(persisted)).toEqual([
      { projectId: "prj_vorteo", nextColor: "green" },
    ]);

    const registry = new FileBackedProjectRegistry(filePath, logger);
    await registry.initialize();

    expect(resolveProjectColorPayload(await registry.get("prj_orchard"))).toEqual({
      name: "blue",
      chosen: true,
    });
    expect(resolveProjectColorPayload(await registry.get("prj_vorteo"))).toEqual({
      name: "green",
      chosen: false,
    });
  });
});
