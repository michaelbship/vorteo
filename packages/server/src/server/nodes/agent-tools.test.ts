import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerExecutionNodeTools } from "./agent-tools.js";
import { captureWorkspaceRootIdentity } from "./client.js";
import type { ExecutionNodeRegistry } from "./registry.js";
import { createPaseoToolCatalog } from "../agent/tools/paseo-tools.js";
import type { PaseoToolConfig, PaseoToolResult } from "../agent/tools/types.js";
import { executionNodesGuidance } from "../agent/system-prompt.js";
import { applyRepinnedFingerprintsToConfig } from "../agent/agent-manager.js";
import { resolveThreadExecutionNodeBinding } from "../session.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

/** Gives a fake registry a certificate for every Node, as a registered Node has. */
function withFingerprints<T extends object>(registry: T): T {
  const known = registry as T & { getNode?: unknown };
  if (typeof known.getNode === "function") return registry;
  return Object.assign(registry, {
    getNode: async (nodeId: string) => ({ nodeId, fingerprint: `fp-${nodeId}` }),
  });
}

/** A thread that pins an unpinned attachment to the registry's certificate on first use. */
const pinFromRegistry = async (
  nodeId: string,
  readFingerprint: () => Promise<string | null>,
): Promise<string> => {
  const fingerprint = await readFingerprint();
  if (!fingerprint) throw new Error(`Node "${nodeId}" is not registered on this Host`);
  return fingerprint;
};

describe("registerExecutionNodeTools", () => {
  it("registers node_status, node_exec, node_fs, and node_transfer and enforces attachedNodeIds scoping", async () => {
    const handlers = new Map<
      string,
      { config: PaseoToolConfig; handler: (input: unknown) => Promise<PaseoToolResult> }
    >();
    const registerTool = (
      name: string,
      config: PaseoToolConfig,
      handler: (input: unknown) => Promise<PaseoToolResult>,
    ) => {
      handlers.set(name, { config, handler });
    };

    const fakeRegistry = {
      listNodes: vi.fn().mockResolvedValue([
        { nodeId: "node_m5", label: "M5 Max", status: "online" },
        { nodeId: "node_studio", label: "Mac Studio", status: "online" },
        { nodeId: "node_other", label: "Unattached Box", status: "online" },
      ]),
      refreshNodes: vi.fn().mockResolvedValue([]),
      refreshNodesByIds: vi.fn().mockResolvedValue([
        { nodeId: "node_m5", label: "M5 Max", status: "online" },
        { nodeId: "node_studio", label: "Mac Studio", status: "online" },
      ]),
      execStart: vi.fn().mockResolvedValue({ jobId: "job_1", state: "running" }),
      fsOp: vi.fn().mockResolvedValue({ path: "/work/a.txt", content: "ok" }),
      transferPull: vi.fn().mockResolvedValue({ transferId: "xfer_1", bytes: 12, sha256: "abc" }),
    } as unknown as ExecutionNodeRegistry;

    registerExecutionNodeTools(registerTool, withFingerprints(fakeRegistry), {
      pinNodeOnFirstUse: pinFromRegistry,
      hostId: "srv_m2",
      callerAgentId: "agent_mira",
      resolveScope: () => ({
        workspaceId: "ws_cinema",
        attachedNodeIds: ["node_m5", "node_studio"],
        primaryNodeId: "node_m5",
      }),
    });

    expect(Array.from(handlers.keys())).toEqual([
      "node_status",
      "node_exec",
      "node_fs",
      "node_transfer",
    ]);

    // node_status filters to attachedNodeIds and reports primaryNodeId
    const statusRes = await handlers.get("node_status")!.handler({});
    expect(statusRes.structuredContent).toEqual({
      primaryNodeId: "node_m5",
      attachedNodeIds: ["node_m5", "node_studio"],
      nodes: [
        { nodeId: "node_m5", label: "M5 Max", status: "online" },
        { nodeId: "node_studio", label: "Mac Studio", status: "online" },
      ],
    });

    // L1: node_status with refresh=true only refreshes attachedNodeIds, never unattached nodes
    await handlers.get("node_status")!.handler({ refresh: true });
    expect(fakeRegistry.refreshNodesByIds).toHaveBeenCalledWith(["node_m5", "node_studio"]);
    expect(fakeRegistry.refreshNodes).not.toHaveBeenCalled();

    const lookup = vi.spyOn(fakeRegistry, "getNode").mockResolvedValueOnce(null);
    const refused = await handlers.get("node_status")!.handler({ refresh: true });
    expect(refused.structuredContent).toMatchObject({
      refusedNodes: [{ nodeId: "node_m5", reason: expect.any(String) }],
      nodes: [{ nodeId: "node_studio" }],
    });
    expect(fakeRegistry.refreshNodesByIds).toHaveBeenLastCalledWith(["node_studio"]);
    lookup.mockRestore();

    // Attached node succeeds with full attribution
    await handlers.get("node_exec")!.handler({
      nodeId: "node_studio",
      action: "start",
      command: "ffmpeg -version",
      priority: "normal",
    });
    expect(fakeRegistry.execStart).toHaveBeenCalledWith(
      "node_studio",
      expect.objectContaining({
        command: "ffmpeg -version",
        attribution: expect.objectContaining({
          hostId: "srv_m2",
          workspaceId: "ws_cinema",
          agentId: "agent_mira",
        }),
      }),
    );

    // Unattached node is rejected cleanly
    await expect(
      handlers.get("node_fs")!.handler({
        nodeId: "node_other",
        action: "read",
        path: "/etc/passwd",
      }),
    ).rejects.toThrow(/not attached to this workspace/i);
  });

  it("denies all nodes when attachedNodeIds is empty and fails closed for unknown callerAgentId (C5)", async () => {
    const handlers = new Map<
      string,
      { config: PaseoToolConfig; handler: (input: unknown) => Promise<PaseoToolResult> }
    >();
    const fakeRegistry = {
      listNodes: vi
        .fn()
        .mockResolvedValue([{ nodeId: "node_m5", label: "M5 Max", status: "online" }]),
      refreshNodes: vi.fn().mockResolvedValue([]),
      refreshNodesByIds: vi.fn().mockResolvedValue([]),
      execStart: vi.fn(),
    } as unknown as ExecutionNodeRegistry;

    registerExecutionNodeTools(
      (name, config, handler) => {
        handlers.set(name, { config, handler });
      },
      withFingerprints(fakeRegistry),
      {
        pinNodeOnFirstUse: pinFromRegistry,
        hostId: "srv_m2",
        callerAgentId: "agent_restricted",
        resolveScope: () => ({
          workspaceId: "ws_empty",
          attachedNodeIds: [],
        }),
      },
    );

    const status = await handlers.get("node_status")!.handler({ refresh: true });
    expect(status.structuredContent).toEqual({
      primaryNodeId: null,
      attachedNodeIds: [],
      nodes: [],
    });
    expect(fakeRegistry.listNodes).not.toHaveBeenCalled();
    expect(fakeRegistry.refreshNodes).not.toHaveBeenCalled();
    expect(fakeRegistry.refreshNodesByIds).not.toHaveBeenCalled();

    await expect(
      handlers.get("node_exec")!.handler({
        nodeId: "node_m5",
        action: "list",
      }),
    ).rejects.toThrow(/no execution nodes attached/i);

    // Unknown callerAgentId in createPaseoToolCatalog fails closed instead of failing open
    const catalog = createPaseoToolCatalog({
      serverId: "srv_m2",
      callerAgentId: "agent_unknown",
      executionNodes: () => fakeRegistry,
      agentManager: {
        getAgent: vi.fn().mockReturnValue(undefined),
        getPluginTools: vi.fn().mockReturnValue([]),
      } as never,
      agentStorage: {} as never,
      providerSnapshotManager: {} as never,
      logger: pino({ level: "silent" }),
    });
    const statusTool = catalog.getTool("node_status");
    const execTool = catalog.getTool("node_exec");
    expect(statusTool).toBeDefined();
    expect(execTool).toBeDefined();

    const unknownStatus = await statusTool!.handler({}, {});
    expect(unknownStatus.structuredContent).toEqual({
      primaryNodeId: null,
      attachedNodeIds: [],
      nodes: [],
    });
    await expect(execTool!.handler({ nodeId: "node_m5", action: "list" }, {})).rejects.toThrow(
      /no execution nodes attached/i,
    );

    // Default/undefined attachedNodeIds and omitted resolveScope MUST fail closed (affirmative attachment required)
    const defaultHandlers = new Map<
      string,
      { config: PaseoToolConfig; handler: (input: unknown) => Promise<PaseoToolResult> }
    >();
    registerExecutionNodeTools(
      (name, config, handler) => {
        defaultHandlers.set(name, { config, handler });
      },
      withFingerprints(fakeRegistry),
      {
        pinNodeOnFirstUse: pinFromRegistry,
        hostId: "srv_m2",
        callerAgentId: "agent_default_unattached",
        resolveScope: () => ({ workspaceId: "ws_default" }),
      },
    );
    const defaultStatus = await defaultHandlers.get("node_status")!.handler({ refresh: true });
    expect(defaultStatus.structuredContent).toEqual({
      primaryNodeId: null,
      attachedNodeIds: [],
      nodes: [],
    });
    expect(fakeRegistry.listNodes).not.toHaveBeenCalled();
    expect(fakeRegistry.refreshNodes).not.toHaveBeenCalled();
    await expect(
      defaultHandlers.get("node_status")!.handler({ nodeId: "node_m5" }),
    ).rejects.toThrow(/no execution nodes attached/i);
    await expect(
      defaultHandlers.get("node_exec")!.handler({ nodeId: "node_m5", action: "list" }),
    ).rejects.toThrow(/no execution nodes attached/i);
    await expect(
      defaultHandlers.get("node_fs")!.handler({ nodeId: "node_m5", action: "list", path: "." }),
    ).rejects.toThrow(/no execution nodes attached/i);
    await expect(
      defaultHandlers.get("node_transfer")!.handler({
        nodeId: "node_m5",
        direction: "pull",
        localPath: "/tmp/x",
        remotePath: "/work/x",
      }),
    ).rejects.toThrow(/no execution nodes attached/i);
  });

  it("confines node_transfer localPath to workspaceCwd and rejects sensitive or escaped paths (C6)", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "vorteo-node-c6-"));
    tempDirs.push(tmp);
    const workspaceCwd = path.join(tmp, "workspace");
    const outsideDir = path.join(tmp, "outside");
    const customPaseoHome = path.join(workspaceCwd, "fake-paseo-home");
    await mkdir(workspaceCwd, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await mkdir(customPaseoHome, { recursive: true });

    const allowedFile = path.join(workspaceCwd, "clip.mov");
    await writeFile(allowedFile, "hello");
    const inWorkspaceSymlink = path.join(workspaceCwd, "link-to-clip.mov");
    await symlink(allowedFile, inWorkspaceSymlink);
    const outsideFile = path.join(outsideDir, "secret.txt");
    await writeFile(outsideFile, "secret");
    const escapeSymlink = path.join(workspaceCwd, "escape-link");
    await symlink(outsideDir, escapeSymlink);
    const danglingSymlink = path.join(workspaceCwd, "dangling-link");
    await symlink(path.join(outsideDir, "future.txt"), danglingSymlink);

    const handlers = new Map<
      string,
      { config: PaseoToolConfig; handler: (input: unknown) => Promise<PaseoToolResult> }
    >();
    const fakeRegistry = {
      transferPush: vi.fn().mockResolvedValue({ transferId: "xfer_push", bytes: 5, sha256: "abc" }),
      transferPull: vi.fn().mockResolvedValue({ transferId: "xfer_pull", bytes: 5, sha256: "abc" }),
    } as unknown as ExecutionNodeRegistry;

    const workspaceRootIdentity = await captureWorkspaceRootIdentity(workspaceCwd);
    registerExecutionNodeTools(
      (name, config, handler) => {
        handlers.set(name, { config, handler });
      },
      withFingerprints(fakeRegistry),
      {
        pinNodeOnFirstUse: pinFromRegistry,
        hostId: "srv_m2",
        paseoHome: customPaseoHome,
        callerAgentId: "agent_mira",
        resolveScope: () => ({
          workspaceId: "ws_cinema",
          workspaceCwd,
          workspaceRootIdentity,
          attachedNodeIds: ["node_studio"],
        }),
      },
    );

    const transfer = handlers.get("node_transfer")!.handler;

    // Valid path inside workspaceCwd succeeds and forwards overwrite option
    await transfer({
      nodeId: "node_studio",
      direction: "pull",
      localPath: path.join(workspaceCwd, "renders", "out.mov"),
      remotePath: "/work/out.mov",
      overwrite: false,
    });
    expect(fakeRegistry.transferPull).toHaveBeenCalledWith(
      "node_studio",
      "/work/out.mov",
      path.join(await realpath(workspaceCwd), "renders", "out.mov"),
      expect.objectContaining({ hostId: "srv_m2", agentId: "agent_mira" }),
      expect.objectContaining({
        overwrite: false,
        authorizedRoot: expect.objectContaining({ realRoot: await realpath(workspaceCwd) }),
      }),
    );

    // Rejects ~/.paseo/node-identity/host.key in BOTH push and pull directions
    await expect(
      transfer({
        nodeId: "node_studio",
        direction: "push",
        localPath: "~/.paseo/node-identity/host.key",
        remotePath: "/work/stolen.key",
      }),
    ).rejects.toThrow(/protected|outside the caller workspace/i);
    await expect(
      transfer({
        nodeId: "node_studio",
        direction: "pull",
        localPath: "~/.paseo/node-identity/host.key",
        remotePath: "/work/poison.key",
      }),
    ).rejects.toThrow(/protected|outside the caller workspace/i);

    // Rejects ../ traversal in BOTH push and pull directions
    await expect(
      transfer({
        nodeId: "node_studio",
        direction: "push",
        localPath: path.join(workspaceCwd, "..", "outside", "secret.txt"),
        remotePath: "/work/stolen.txt",
      }),
    ).rejects.toThrow(/outside the authorized workspace root|outside the caller workspace/i);
    await expect(
      transfer({
        nodeId: "node_studio",
        direction: "pull",
        localPath: path.join(workspaceCwd, "..", "outside", "overwrite.txt"),
        remotePath: "/work/overwrite.txt",
      }),
    ).rejects.toThrow(/outside the authorized workspace root|outside the caller workspace/i);

    // Rejects in-workspace final symlink in BOTH push and pull directions (preserves final-component semantics)
    await expect(
      transfer({
        nodeId: "node_studio",
        direction: "push",
        localPath: inWorkspaceSymlink,
        remotePath: "/work/clip.mov",
      }),
    ).rejects.toThrow(/symbolic link/i);
    await expect(
      transfer({
        nodeId: "node_studio",
        direction: "pull",
        localPath: inWorkspaceSymlink,
        remotePath: "/work/clip.mov",
        overwrite: true,
      }),
    ).rejects.toThrow(/symbolic link/i);

    // Rejects symlink escaping workspace
    await expect(
      transfer({
        nodeId: "node_studio",
        direction: "push",
        localPath: path.join(escapeSymlink, "secret.txt"),
        remotePath: "/work/stolen.txt",
      }),
    ).rejects.toThrow(/symbolic link|outside/i);

    // Rejects dangling symlink pointing outside workspace
    await expect(
      transfer({
        nodeId: "node_studio",
        direction: "pull",
        localPath: danglingSymlink,
        remotePath: "/work/out.txt",
      }),
    ).rejects.toThrow(/symbolic link|outside/i);

    // Rejects paseoHome even if nested under workspace
    await expect(
      transfer({
        nodeId: "node_studio",
        direction: "push",
        localPath: path.join(customPaseoHome, "node-identity", "host.key"),
        remotePath: "/work/stolen.key",
      }),
    ).rejects.toThrow(/protected Host directory/i);

    // Rejects .ssh path
    await expect(
      transfer({
        nodeId: "node_studio",
        direction: "push",
        localPath: path.join(workspaceCwd, ".ssh", "id_ed25519"),
        remotePath: "/work/id",
      }),
    ).rejects.toThrow(/protected \.ssh/i);

    // Refuses cleanly when callerAgentId is set without workspaceCwd
    const noCwdHandlers = new Map<
      string,
      { config: PaseoToolConfig; handler: (input: unknown) => Promise<PaseoToolResult> }
    >();
    registerExecutionNodeTools(
      (name, config, handler) => {
        noCwdHandlers.set(name, { config, handler });
      },
      withFingerprints(fakeRegistry),
      {
        pinNodeOnFirstUse: pinFromRegistry,
        hostId: "srv_m2",
        callerAgentId: "agent_no_cwd",
        resolveScope: () => ({
          workspaceId: "ws_no_cwd",
          attachedNodeIds: ["node_studio"],
        }),
      },
    );
    await expect(
      noCwdHandlers.get("node_transfer")!.handler({
        nodeId: "node_studio",
        direction: "pull",
        localPath: allowedFile,
        remotePath: "/work/out.mov",
      }),
    ).rejects.toThrow(/workspace directory is unavailable/i);
  });

  it("normalizes, inherits, and scopes thread execution node bindings (C5)", () => {
    expect(
      resolveThreadExecutionNodeBinding({
        attachedNodeIds: ["node_studio", "node_studio"],
        primaryNodeId: "node_m5",
      }),
    ).toEqual({
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: "node_m5",
    });

    // Subagent without explicit nodes inherits parent scope
    expect(
      resolveThreadExecutionNodeBinding(
        {},
        { attachedNodeIds: ["node_m5", "node_studio"], primaryNodeId: "node_m5" },
      ),
    ).toEqual({
      attachedNodeIds: ["node_m5", "node_studio"],
      primaryNodeId: "node_m5",
    });

    // Subagent cannot escalate beyond parent's attached nodes (partial overlap keeps intersection)
    expect(
      resolveThreadExecutionNodeBinding(
        { attachedNodeIds: ["node_studio", "node_unauth"], primaryNodeId: "node_unauth" },
        { attachedNodeIds: ["node_m5", "node_studio"], primaryNodeId: "node_m5" },
      ),
    ).toEqual({
      attachedNodeIds: ["node_studio"],
    });

    // C5: Scoped child requesting only unattached nodes throws rather than escalating to unrestricted
    expect(() =>
      resolveThreadExecutionNodeBinding(
        { attachedNodeIds: ["node_unauth"] },
        { attachedNodeIds: ["node_m5", "node_studio"], primaryNodeId: "node_m5" },
      ),
    ).toThrow(/outside the caller's attached node scope/i);

    expect(() =>
      resolveThreadExecutionNodeBinding(
        { primaryNodeId: "node_unauth" },
        { attachedNodeIds: ["node_m5"] },
      ),
    ).toThrow(/outside the caller's attached node scope/i);

    // C5: Empty attachedNodeIds ([]) stays explicitly restricted instead of becoming unrestricted
    expect(resolveThreadExecutionNodeBinding({}, { attachedNodeIds: [] })).toEqual({
      attachedNodeIds: [],
    });
    expect(() =>
      resolveThreadExecutionNodeBinding({ attachedNodeIds: ["node_m5"] }, { attachedNodeIds: [] }),
    ).toThrow(/outside the caller's attached node scope/i);

    // Restored/legacy parent agent with missing attachedNodeIds field MUST fail closed (require affirmative parent auth)
    expect(resolveThreadExecutionNodeBinding({}, {})).toEqual({
      attachedNodeIds: [],
    });
    expect(resolveThreadExecutionNodeBinding({}, { primaryNodeId: "node_m5" })).toEqual({
      attachedNodeIds: [],
    });
    expect(() => resolveThreadExecutionNodeBinding({ attachedNodeIds: ["node_m5"] }, {})).toThrow(
      /outside the caller's attached node scope/i,
    );
    expect(() => resolveThreadExecutionNodeBinding({ primaryNodeId: "node_m5" }, {})).toThrow(
      /outside the caller's attached node scope/i,
    );

    // Caller-less trusted owner flow legitimately selects nodes
    expect(resolveThreadExecutionNodeBinding({ attachedNodeIds: ["node_m5"] }, undefined)).toEqual({
      attachedNodeIds: ["node_m5"],
    });
  });

  it("allows cancelling caller's own in-flight job after live detach while blocking other calls (S5)", async () => {
    const handlers = new Map<
      string,
      { config: PaseoToolConfig; handler: (input: unknown) => Promise<PaseoToolResult> }
    >();
    let attached = ["node_m5"];
    const fakeRegistry = {
      getNode: vi.fn().mockResolvedValue({ nodeId: "node_m5", fingerprint: "fp_m5_v1" }),
      execStart: vi.fn().mockResolvedValue({ jobId: "job_own_1", state: "running" }),
      execCancel: vi.fn().mockResolvedValue({ jobId: "job_own_1", state: "cancelled" }),
      execList: vi
        .fn()
        .mockResolvedValue([
          { jobId: "job_other_2", agentId: "agent_other", threadId: "agent_other" },
        ]),
    } as unknown as ExecutionNodeRegistry;

    registerExecutionNodeTools(
      (name, config, handler) => {
        handlers.set(name, { config, handler });
      },
      withFingerprints(fakeRegistry),
      {
        pinNodeOnFirstUse: pinFromRegistry,
        hostId: "srv_m2",
        callerAgentId: "agent_mira",
        resolveScope: () => ({
          workspaceId: "ws_1",
          attachedNodeIds: attached,
          attachedNodeFingerprints: { node_m5: "fp_m5_v1" },
        }),
      },
    );

    await handlers.get("node_exec")!.handler({
      nodeId: "node_m5",
      action: "start",
      command: "sleep 30",
    });

    // Detach node_m5 live
    attached = [];

    // New start is blocked
    await expect(
      handlers.get("node_exec")!.handler({
        nodeId: "node_m5",
        action: "start",
        command: "echo blocked",
      }),
    ).rejects.toThrow(/no execution nodes attached/i);

    // Cancelling another agent's job is blocked WITHOUT probing execList (S-b)
    await expect(
      handlers.get("node_exec")!.handler({
        nodeId: "node_m5",
        action: "cancel",
        jobId: "job_other_2",
      }),
    ).rejects.toThrow(/no execution nodes attached/i);
    expect(fakeRegistry.execList).not.toHaveBeenCalled();

    // Cancelling this agent's own started job still succeeds
    await handlers.get("node_exec")!.handler({
      nodeId: "node_m5",
      action: "cancel",
      jobId: "job_own_1",
    });
    expect(fakeRegistry.execCancel).toHaveBeenCalledWith("node_m5", "job_own_1");
  });

  it("narrows an unloaded child's restored nodes against its parent's current attached set (S-e)", async () => {
    const { intersectChildNodeBindingWithParent } = await import("../agent/agent-manager.js");
    const childConfig: {
      attachedNodeIds?: string[];
      attachedNodeFingerprints?: Record<string, string>;
      primaryNodeId?: string;
    } = {
      attachedNodeIds: ["node_m5", "node_studio"],
      attachedNodeFingerprints: { node_m5: "fp_m5", node_studio: "fp_studio" },
      primaryNodeId: "node_studio",
    };

    const changed = intersectChildNodeBindingWithParent(childConfig, ["node_m5"]);
    expect(changed).toBe(true);
    expect(childConfig).toEqual({
      attachedNodeIds: ["node_m5"],
      attachedNodeFingerprints: { node_m5: "fp_m5" },
    });

    // Parent detached all nodes -> child restores to [] and clears fingerprints
    const cleared = intersectChildNodeBindingWithParent(childConfig, []);
    expect(cleared).toBe(true);
    expect(childConfig).toEqual({
      attachedNodeIds: [],
    });
  });

  it("fails closed when a re-registered node reuses a nodeId with a different fingerprint (S7)", async () => {
    const handlers = new Map<
      string,
      { config: PaseoToolConfig; handler: (input: unknown) => Promise<PaseoToolResult> }
    >();
    const fakeRegistry = {
      getNode: vi.fn().mockResolvedValue({
        nodeId: "node_m5",
        label: "Replacement Machine",
        fingerprint: "fp_replaced_9999",
        status: "online",
      }),
      listNodes: vi.fn().mockResolvedValue([
        {
          nodeId: "node_m5",
          label: "Replacement Machine",
          fingerprint: "fp_replaced_9999",
          status: "online",
        },
      ]),
      execStart: vi.fn(),
    } as unknown as ExecutionNodeRegistry;

    registerExecutionNodeTools(
      (name, config, handler) => {
        handlers.set(name, { config, handler });
      },
      withFingerprints(fakeRegistry),
      {
        pinNodeOnFirstUse: pinFromRegistry,
        hostId: "srv_m2",
        callerAgentId: "agent_mira",
        resolveScope: () => ({
          workspaceId: "ws_1",
          attachedNodeIds: ["node_m5"],
          attachedNodeFingerprints: { node_m5: "fp_original_1111" },
        }),
      },
    );

    await expect(
      handlers.get("node_exec")!.handler({
        nodeId: "node_m5",
        action: "start",
        command: "whoami",
      }),
    ).rejects.toThrow(/fingerprint changed since attachment/i);
    expect(fakeRegistry.execStart).not.toHaveBeenCalled();

    const status = await handlers.get("node_status")!.handler({});
    expect(status.structuredContent).toEqual({
      primaryNodeId: null,
      attachedNodeIds: ["node_m5"],
      refusedNodes: [{ nodeId: "node_m5", reason: expect.stringMatching(/fingerprint changed/) }],
      nodes: [],
    });
  });

  it("propagates re-pinned certificate fingerprints to descendants holding the old pin without widening (F6)", () => {
    const childConfig: {
      provider: "codex";
      cwd: string;
      attachedNodeIds?: string[];
      attachedNodeFingerprints?: Record<string, string>;
    } = {
      provider: "codex",
      cwd: "/tmp",
      attachedNodeIds: ["node_a"],
      attachedNodeFingerprints: { node_a: "fp_a_old" },
    };
    const updated = applyRepinnedFingerprintsToConfig(childConfig, ["node_a", "node_b"], {
      node_a: "fp_a_new",
      node_b: "fp_b_new",
    });
    expect(updated).toEqual(["node_a"]);
    expect(childConfig.attachedNodeIds).toEqual(["node_a"]);
    expect(childConfig.attachedNodeFingerprints).toEqual({ node_a: "fp_a_new" });
    // Second pass is a no-op once already matching
    expect(
      applyRepinnedFingerprintsToConfig(childConfig, ["node_a"], { node_a: "fp_a_new" }),
    ).toEqual([]);
  });

  it("emits primary and attached node guidance only when nodes are configured", () => {
    expect(executionNodesGuidance({})).toBeUndefined();
    const guidance = executionNodesGuidance({
      primaryNodeId: "node_m5",
      attachedNodeIds: ["node_m5", "node_studio"],
    });
    expect(guidance).toContain("Primary Execution Node: node_m5");
    expect(guidance).toContain("Attached Execution Nodes: node_m5, node_studio");
  });
});
