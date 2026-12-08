import type { PreviewVersion } from "@getpaseo/protocol/previews";
import { describe, expect, it } from "vitest";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import {
  collectGlobalLivePreviews,
  collectHostLivePreviews,
  collectWorkspaceLivePreviews,
  type HostPreviewEntry,
} from "./live-preview-model";

function makeWorkspace({
  id,
  name,
  projectDisplayName,
  origin,
  scriptName = "preview",
}: {
  id: string;
  name: string;
  projectDisplayName: string;
  origin?: string;
  scriptName?: string;
}): WorkspaceDescriptor {
  return {
    id,
    name,
    title: name,
    projectDisplayName,
    scripts: origin
      ? [
          {
            scriptName,
            type: "service",
            lifecycle: "running",
            preview: {
              state: "ready",
              origin,
            },
          },
        ]
      : [],
  } as unknown as WorkspaceDescriptor;
}

function makeUrlVersion({
  id,
  workspaceId,
  lineage,
  title,
  liveUrl,
  description,
  hasThumbnail = false,
  number = 1,
  createdAt = "2026-12-06T01:00:00.000Z",
}: {
  id: string;
  workspaceId?: string;
  lineage: string;
  title: string;
  liveUrl: string;
  description?: string;
  hasThumbnail?: boolean;
  number?: number;
  createdAt?: string;
}): PreviewVersion {
  return {
    id,
    lineage,
    number,
    kind: "url",
    title,
    description,
    liveUrl,
    hasThumbnail,
    workspaceId,
    agentId: "agent-1",
    createdAt,
    annotations: [],
  } as unknown as PreviewVersion;
}

describe("live-preview-model", () => {
  it("keeps both same-origin artifact lineages once alongside a managed service in workspace list", () => {
    const workspace = makeWorkspace({
      id: "wks_a",
      name: "Alpha",
      projectDisplayName: "Project Alpha",
      origin: "https://lab.example.ts.net:44444",
      scriptName: "web-dev",
    });
    const urlVersions = [
      makeUrlVersion({
        id: "ver_root",
        workspaceId: "wks_a",
        lineage: "live-root",
        title: "Alpha App",
        description: "Primary landing page",
        liveUrl: "https://lab.example.ts.net:44444/",
        createdAt: "2026-12-06T01:00:00.000Z",
      }),
      makeUrlVersion({
        id: "ver_settings",
        workspaceId: "wks_a",
        lineage: "live-settings",
        title: "Alpha Settings",
        description: "Settings preview route",
        liveUrl: "https://lab.example.ts.net:44444/settings/general",
        createdAt: "2026-12-06T01:05:00.000Z",
      }),
    ];

    const rows = collectWorkspaceLivePreviews({
      serverId: "srv_1",
      workspace,
      urlVersions,
    });

    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.url)).toEqual([
      "https://lab.example.ts.net:44444/",
      "https://lab.example.ts.net:44444/settings/general",
    ]);
    expect(rows[0]).toMatchObject({
      title: "Alpha App",
      description: "Primary landing page",
      artifactLineage: "live-root",
      workspaceId: "wks_a",
    });
    expect(rows[0]?.script?.scriptName).toBe("web-dev");
    expect(rows[1]).toMatchObject({
      title: "Alpha Settings",
      description: "Settings preview route",
      artifactLineage: "live-settings",
      script: null,
    });
  });

  it("keeps both same-origin artifact lineages once in global host list and isolates another workspace's metadata", () => {
    const wksA = makeWorkspace({
      id: "wks_a",
      name: "Alpha",
      projectDisplayName: "Project Alpha",
      origin: "https://lab.example.ts.net:44444",
      scriptName: "web-dev",
    });
    const wksB = makeWorkspace({
      id: "wks_b",
      name: "Beta",
      projectDisplayName: "Project Beta",
    });
    const entry: HostPreviewEntry = {
      serverId: "srv_1",
      workspaces: new Map([
        [wksA.id, wksA],
        [wksB.id, wksB],
      ]),
      artifactsV2: true,
    };
    const metaVersions = [
      makeUrlVersion({
        id: "ver_a_root",
        workspaceId: "wks_a",
        lineage: "live-root",
        title: "Alpha Home",
        liveUrl: "https://lab.example.ts.net:44444/",
        createdAt: "2026-12-06T01:00:00.000Z",
      }),
      makeUrlVersion({
        id: "ver_a_docs",
        workspaceId: "wks_a",
        lineage: "live-docs",
        title: "Alpha Docs",
        liveUrl: "https://lab.example.ts.net:44444/docs",
        createdAt: "2026-12-06T01:02:00.000Z",
      }),
      makeUrlVersion({
        id: "ver_b_admin",
        workspaceId: "wks_b",
        lineage: "beta-admin",
        title: "Beta Admin",
        description: "Belongs strictly to Beta",
        liveUrl: "https://lab.example.ts.net:44444/admin",
        createdAt: "2026-12-06T01:10:00.000Z",
      }),
    ];

    const rows = collectHostLivePreviews(entry, "Lab Host", metaVersions);

    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.url)).toEqual([
      "https://lab.example.ts.net:44444/",
      "https://lab.example.ts.net:44444/docs",
      "https://lab.example.ts.net:44444/admin",
    ]);
    expect(rows[0]).toMatchObject({
      workspaceId: "wks_a",
      projectLabel: "Project Alpha",
      title: "Alpha Home",
    });
    expect(rows[1]).toMatchObject({
      workspaceId: "wks_a",
      projectLabel: "Project Alpha",
      title: "Alpha Docs",
      script: null,
    });
    expect(rows[2]).toMatchObject({
      workspaceId: "wks_b",
      projectLabel: "Project Beta",
      title: "Beta Admin",
      description: "Belongs strictly to Beta",
      script: null,
    });
  });

  it("never borrows metadata from a different workspace when a managed service has no own-workspace artifact", () => {
    const wksA = makeWorkspace({
      id: "wks_a",
      name: "Alpha",
      projectDisplayName: "Project Alpha",
      origin: "https://lab.example.ts.net:44444",
      scriptName: "alpha-preview",
    });
    const wksB = makeWorkspace({
      id: "wks_b",
      name: "Beta",
      projectDisplayName: "Project Beta",
    });
    const entry: HostPreviewEntry = {
      serverId: "srv_1",
      workspaces: new Map([
        [wksA.id, wksA],
        [wksB.id, wksB],
      ]),
      artifactsV2: true,
    };
    const metaVersions = [
      makeUrlVersion({
        id: "ver_b_root",
        workspaceId: "wks_b",
        lineage: "beta-root",
        title: "Beta Dashboard",
        description: "Beta's own link",
        liveUrl: "https://lab.example.ts.net:44444/",
      }),
    ];

    const globalRows = collectGlobalLivePreviews(
      [entry],
      new Map([["srv_1", "Lab Host"]]),
      new Map([["srv_1", metaVersions]]),
    );

    expect(globalRows).toHaveLength(2);
    const managedRow = globalRows.find((r) => r.script !== null);
    const betaRow = globalRows.find((r) => r.script === null);
    expect(managedRow).toMatchObject({
      workspaceId: "wks_a",
      projectLabel: "Project Alpha",
      title: "alpha-preview",
      description: null,
      artifactVersionId: undefined,
    });
    expect(betaRow).toMatchObject({
      workspaceId: "wks_b",
      projectLabel: "Project Beta",
      title: "Beta Dashboard",
      description: "Beta's own link",
      artifactVersionId: "ver_b_root",
    });
  });

  it("collapses multiple versions of the same lineage so older versions do not duplicate", () => {
    const workspace = makeWorkspace({
      id: "wks_a",
      name: "Alpha",
      projectDisplayName: "Project Alpha",
      origin: "https://lab.example.ts.net:44444",
      scriptName: "web",
    });
    const urlVersions = [
      makeUrlVersion({
        id: "ver_1",
        workspaceId: "wks_a",
        lineage: "live-app",
        number: 1,
        title: "Alpha v1",
        liveUrl: "https://lab.example.ts.net:44444/",
        createdAt: "2026-12-06T01:00:00.000Z",
      }),
      makeUrlVersion({
        id: "ver_2",
        workspaceId: "wks_a",
        lineage: "live-app",
        number: 2,
        title: "Alpha v2",
        liveUrl: "https://lab.example.ts.net:44444/",
        createdAt: "2026-12-06T01:10:00.000Z",
      }),
      makeUrlVersion({
        id: "ver_sibling",
        workspaceId: "wks_a",
        lineage: "live-storybook",
        number: 1,
        title: "Storybook",
        liveUrl: "https://lab.example.ts.net:44444/storybook",
        createdAt: "2026-12-06T01:05:00.000Z",
      }),
    ];

    const rows = collectWorkspaceLivePreviews({
      serverId: "srv_1",
      workspace,
      urlVersions,
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ title: "Alpha v2", artifactVersionId: "ver_2" });
    expect(rows[1]).toMatchObject({ title: "Storybook", artifactVersionId: "ver_sibling" });
  });

  it("propagates hasThumbnail for managed and standalone live preview rows", () => {
    const workspace = makeWorkspace({
      id: "wks_a",
      name: "Alpha",
      projectDisplayName: "Project Alpha",
      origin: "https://lab.example.ts.net:44444",
      scriptName: "web",
    });
    const urlVersions = [
      makeUrlVersion({
        id: "ver_managed",
        workspaceId: "wks_a",
        lineage: "live-app",
        title: "Alpha App",
        liveUrl: "https://lab.example.ts.net:44444/",
        hasThumbnail: true,
      }),
      makeUrlVersion({
        id: "ver_standalone",
        workspaceId: "wks_a",
        lineage: "live-docs",
        title: "Alpha Docs",
        liveUrl: "https://lab.example.ts.net:44444/docs",
        hasThumbnail: true,
      }),
    ];

    const rows = collectWorkspaceLivePreviews({
      serverId: "srv_1",
      workspace,
      urlVersions,
    });

    expect(rows[0]).toMatchObject({ artifactVersionId: "ver_managed", hasThumbnail: true });
    expect(rows[1]).toMatchObject({ artifactVersionId: "ver_standalone", hasThumbnail: true });
  });
});
