import { describe, expect, it } from "vitest";
import { PARENT_AGENT_ID_LABEL, THREAD_FOLDER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { resolveCreateAgentIntent } from "./intent.js";

describe("resolveCreateAgentIntent", () => {
  it("keeps caller parentage when an explicit workspace changes placement", async () => {
    const intent = await resolveCreateAgentIntent({
      explicitWorkspaceId: "workspace-isolated",
      caller: { id: "parent-agent", cwd: "/parent", workspaceId: "workspace-parent" },
      labels: { purpose: "review" },
      resolveWorkspace: async (workspaceId) => ({ workspaceId, cwd: "/isolated" }),
      createWorkspace: async () => ({ workspaceId: "workspace-created", cwd: "/created" }),
    });

    expect(intent).toEqual({
      workspaceId: "workspace-isolated",
      cwd: "/isolated",
      parentAgentId: "parent-agent",
      labels: {
        purpose: "review",
        [PARENT_AGENT_ID_LABEL]: "parent-agent",
      },
    });
  });

  it("defaults an agent caller to its workspace without creating one", async () => {
    let createCount = 0;
    const intent = await resolveCreateAgentIntent({
      caller: { id: "parent-agent", cwd: "/parent", workspaceId: "workspace-parent" },
      resolveWorkspace: async (workspaceId) => ({ workspaceId, cwd: "/unused" }),
      createWorkspace: async () => {
        createCount += 1;
        return { workspaceId: "workspace-created", cwd: "/created" };
      },
    });

    expect(intent.workspaceId).toBe("workspace-parent");
    expect(intent.cwd).toBe("/parent");
    expect(intent.parentAgentId).toBe("parent-agent");
    expect(createCount).toBe(0);
  });

  it("creates a workspace for a human caller with no workspace context", async () => {
    const intent = await resolveCreateAgentIntent({
      caller: null,
      resolveWorkspace: async (workspaceId) => ({ workspaceId, cwd: "/unused" }),
      createWorkspace: async () => ({ workspaceId: "workspace-created", cwd: "/created" }),
    });

    expect(intent).toEqual({
      workspaceId: "workspace-created",
      cwd: "/created",
      parentAgentId: null,
      labels: {},
    });
  });

  it("keeps legacy detached creation independent", async () => {
    const intent = await resolveCreateAgentIntent({
      caller: { id: "parent-agent", cwd: "/parent", workspaceId: "workspace-parent" },
      labels: { [PARENT_AGENT_ID_LABEL]: "spoofed-parent" },
      legacyDetached: true,
      resolveWorkspace: async (workspaceId) => ({ workspaceId, cwd: "/unused" }),
      createWorkspace: async () => ({ workspaceId: "workspace-created", cwd: "/created" }),
    });

    expect(intent).toEqual({
      workspaceId: "workspace-parent",
      cwd: "/parent",
      parentAgentId: null,
      labels: {},
    });
  });

  // Rows F4 and F5 of the filing table in thread-folder-filing.ts. Both create paths end here.
  it.each([
    ["F4: no folderId takes the caller's folder", { callerFolder: "f-caller" }, "f-caller"],
    ["F4: no folderId and an unfiled caller stays at the top", {}, undefined],
    [
      "F4: a detached thread still takes the caller's folder",
      { callerFolder: "f-caller", detached: true },
      "f-caller",
    ],
    [
      "F5: a folderId wins over the caller's folder",
      { callerFolder: "f-caller", folderId: "f-new" },
      "f-new",
    ],
    [
      "F5: an empty folderId files at the top, not with the caller",
      { callerFolder: "f-caller", folderId: "" },
      undefined,
    ],
    ["F5: a folderId needs no caller", { folderId: "f-new", noCaller: true }, "f-new"],
    [
      "F1: the owner's app label is kept as sent",
      { callerFolder: "f-caller", label: "f-owner" },
      "f-owner",
    ],
  ] as const)("%s", async (_name, given, expected) => {
    const input: {
      callerFolder?: string;
      folderId?: string;
      label?: string;
      detached?: boolean;
      noCaller?: boolean;
    } = given;
    const intent = await resolveCreateAgentIntent({
      caller: input.noCaller
        ? null
        : {
            id: "parent-agent",
            cwd: "/parent",
            workspaceId: "workspace-parent",
            labels: input.callerFolder ? { [THREAD_FOLDER_ID_LABEL]: input.callerFolder } : {},
          },
      ...(input.folderId !== undefined ? { folderId: input.folderId } : {}),
      ...(input.label ? { labels: { [THREAD_FOLDER_ID_LABEL]: input.label } } : {}),
      legacyDetached: input.detached,
      resolveWorkspace: async (workspaceId) => ({ workspaceId, cwd: "/unused" }),
      createWorkspace: async () => ({ workspaceId: "workspace-created", cwd: "/created" }),
    });
    expect(intent.labels[THREAD_FOLDER_ID_LABEL]).toBe(expected);
  });
});
