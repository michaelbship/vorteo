import { QueryClient } from "@tanstack/react-query";
import type { InstallationProfilesSnapshot } from "@getpaseo/protocol/execution-installation";
import {
  MutableDaemonConfigSchema,
  WorkspaceDescriptorPayloadSchema,
  type AgentProfile,
  type AgentSnapshotPayload,
  type MutableDaemonConfig,
} from "@getpaseo/protocol/messages";
import { describe, expect, it, vi } from "vitest";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { useSessionStore } from "@/stores/session-store";
import {
  PROFILE_NODE_ACCESS_UNVERIFIED_MESSAGE,
  PROFILE_NODE_ACCESS_UPDATE_MESSAGE,
  supportsAgentProfiles,
} from "./capabilities";
import {
  assertDestinationProfileLaunchSupported,
  guardDraftClientBeforeDispatch,
} from "./draft-node-access-guard";
import { createEnvironmentProfileSuccessor, createProfileSuccessor } from "./successor";

describe("agent profile capabilities", () => {
  it("requires storage and live config application support", () => {
    expect(supportsAgentProfiles(undefined)).toBe(false);
    expect(supportsAgentProfiles({ agentProfiles: true })).toBe(false);
    expect(supportsAgentProfiles({ agentConfigApply: true })).toBe(false);
    expect(supportsAgentProfiles({ agentProfiles: true, agentConfigApply: true })).toBe(true);
  });
});

describe("profile Node access on a Host without the feature", () => {
  const plain: AgentProfile = { id: "plain", name: "Plain", provider: "codex", model: "gpt-5.4" };
  const restricted: AgentProfile = { ...plain, id: "chat", nodeAccess: { mode: "none" } };
  const tightened = { ...restricted, id: plain.id };
  const mainHostOnly: AgentProfile = {
    ...plain,
    id: "main-host-only",
    nodeAccess: { mode: "selected", includeMainHost: true },
  };
  const baseConfig = MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } });
  const host = (supported: boolean, profiles: AgentProfile[] | null) => ({
    supportsAgentProfileNodeAccess: () => supported,
    getDaemonConfig: async () => {
      if (!profiles) throw new Error("offline");
      return { config: { ...baseConfig, agentProfiles: profiles } };
    },
  });
  const guard = (client: ReturnType<typeof host>, profileId: string, known?: AgentProfile) =>
    assertDestinationProfileLaunchSupported({
      serverId: "srv",
      profileId,
      client,
      ...(known ? { knownProfile: known } : {}),
    });

  it("a Host that applies profile Node access launches any profile", async () => {
    await expect(guard(host(true, null), "chat", restricted)).resolves.toBeUndefined();
  });

  it("an older Host refuses a restricted profile and launches a plain one it can read", async () => {
    await expect(guard(host(false, [restricted]), "chat", restricted)).rejects.toThrow(
      PROFILE_NODE_ACCESS_UPDATE_MESSAGE,
    );
    await expect(guard(host(false, [restricted]), "chat")).rejects.toThrow(
      PROFILE_NODE_ACCESS_UPDATE_MESSAGE,
    );
    await expect(guard(host(false, [mainHostOnly]), mainHostOnly.id)).rejects.toThrow(
      PROFILE_NODE_ACCESS_UPDATE_MESSAGE,
    );
    await expect(guard(host(false, [plain]), "plain")).resolves.toBeUndefined();
  });

  it("uses the connected Host capability over a stale session snapshot", async () => {
    const { sessions } = useSessionStore.getState();
    useSessionStore.setState({
      sessions: {
        ...sessions,
        srv: {
          ...sessions.srv,
          serverInfo: { features: { agentProfileNodeAccess: true } },
        } as (typeof sessions)[string],
      },
    });
    try {
      await expect(guard(host(false, [mainHostOnly]), mainHostOnly.id)).rejects.toThrow(
        PROFILE_NODE_ACCESS_UPDATE_MESSAGE,
      );
    } finally {
      useSessionStore.setState({ sessions });
    }
  });

  it("an older Host whose profiles cannot be read refuses the launch", async () => {
    await expect(guard(host(false, null), "plain")).rejects.toThrow(
      PROFILE_NODE_ACCESS_UNVERIFIED_MESSAGE,
    );
  });

  function legacyPreferences(workflow: AgentProfile) {
    return {
      version: 1 as const,
      revision: 1,
      providers: {
        claude: {
          defaults: {},
          preferredModels: [],
          preferredThinkingOptions: [],
          defaultWorkflowId: null,
          workflows: [workflow],
        },
      },
      legacyProfiles: {
        "legacy-chat": { provider: "claude", providerType: "claude", workflowId: "chat" },
      },
    };
  }

  function restrictedWorkflow() {
    return { ...restricted, provider: "claude" };
  }

  async function verify(
    profileId: string,
    config: Partial<MutableDaemonConfig>,
    options?: Pick<
      Parameters<typeof assertDestinationProfileLaunchSupported>[0],
      "queryClient" | "readInstallationProfiles"
    >,
  ) {
    await assertDestinationProfileLaunchSupported({
      serverId: "srv",
      profileId,
      client: {
        ...host(false, []),
        getDaemonConfig: async () => ({ config: { ...baseConfig, ...config } }),
      },
      ...options,
    });
  }

  async function checkSuccessors() {
    const source: AgentSnapshotPayload = {
      id: "source",
      cwd: "/source",
      provider: "codex",
      model: plain.model ?? null,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      lastUserMessageAt: null,
      status: "idle",
      capabilities: {
        supportsStreaming: true,
        supportsSessionPersistence: true,
        supportsDynamicModes: true,
        supportsMcpServers: true,
        supportsReasoningStream: true,
        supportsToolInvocations: true,
      },
      currentModeId: "auto",
      availableModes: [],
      pendingPermissions: [],
      persistence: null,
      title: "Source",
      labels: {},
    };
    const workspace = WorkspaceDescriptorPayloadSchema.parse({
      id: "destination",
      projectId: "project",
      projectDisplayName: "Project",
      projectRootPath: "/destination",
      workspaceDirectory: "/destination",
      projectKind: "git",
      workspaceKind: "worktree",
      name: "Destination",
      status: "done",
      activityAt: null,
    });
    const client = {
      supportsAgentProfileNodeAccess: () => false,
      getDaemonConfig: async () => ({
        requestId: "config",
        config: { ...baseConfig, agentProfiles: [restricted, tightened] },
      }),
      fetchAgents: vi.fn().mockResolvedValue({ entries: [] }),
      fetchAgent: vi.fn().mockResolvedValue({ agent: source }),
      fetchAgentTimeline: vi.fn(),
      fetchWorkspaces: async () => ({
        entries: [workspace],
        pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
      }),
      createAgent: vi.fn().mockResolvedValue(source),
    };
    const capableSource = { ...client, supportsAgentProfileNodeAccess: () => true };
    for (const profile of [restricted, plain]) {
      await expect(createProfileSuccessor(client, source, profile, "Context")).rejects.toThrow(
        PROFILE_NODE_ACCESS_UPDATE_MESSAGE,
      );
      await expect(
        createEnvironmentProfileSuccessor({
          sourceClient: capableSource,
          destinationClient: client,
          source,
          sourceServerId: "source-host",
          profile,
          reviewedContext: "Context",
          workspaceId: workspace.id,
        }),
      ).rejects.toThrow(PROFILE_NODE_ACCESS_UPDATE_MESSAGE);
    }
    expect(client.createAgent).not.toHaveBeenCalled();
  }

  async function checkInstallation() {
    const preferences = legacyPreferences({ id: "chat", name: "Chat", provider: "claude" });
    const bound: MutableDaemonConfig = {
      ...baseConfig,
      providers: { claude: { enabled: true } },
      sharedProviderPreferences: {
        ...preferences,
        installation: {
          installationId: "11111111-1111-4111-8111-111111111111",
          environment: "host",
          serverId: "srv",
          revision: 1,
        },
      },
    };
    const live: InstallationProfilesSnapshot = {
      version: 1,
      revision: 2,
      sources: {},
      providers: {
        claude: { ...preferences.providers.claude, workflows: [restrictedWorkflow()] },
      },
    };
    await expect(
      verify("legacy-chat", bound, { readInstallationProfiles: async () => live }),
    ).rejects.toThrow(PROFILE_NODE_ACCESS_UPDATE_MESSAGE);
    await expect(
      verify("legacy-chat", bound, {
        readInstallationProfiles: async () => ({
          ...live,
          revision: 0,
          providers: preferences.providers,
        }),
      }),
    ).rejects.toThrow(PROFILE_NODE_ACCESS_UNVERIFIED_MESSAGE);
    const currentProfile = { ...restrictedWorkflow(), id: "shared-profile/any/chat" };
    await expect(
      verify("older-chat", bound, {
        readInstallationProfiles: async () => ({
          ...live,
          profileLibrary: {
            version: 2,
            profiles: [currentProfile],
            defaultProfileId: null,
            aliases: { "older-chat": currentProfile.id },
          },
        }),
      }),
    ).rejects.toThrow(PROFILE_NODE_ACCESS_UPDATE_MESSAGE);
    await expect(
      verify("legacy-chat", bound, {
        readInstallationProfiles: async () => {
          throw new Error("offline");
        },
      }),
    ).rejects.toThrow(PROFILE_NODE_ACCESS_UNVERIFIED_MESSAGE);
  }

  async function checkReconnect() {
    async function dispatchAfterReconnect(next: ReturnType<typeof host>) {
      let current: ReturnType<typeof host> = {
        ...host(false, []),
        getDaemonConfig: async () => {
          current = next;
          return { config: { ...baseConfig, agentProfiles: [plain] } };
        },
      };
      return guardDraftClientBeforeDispatch({
        serverId: "srv",
        profileId: plain.id,
        resolveClient: () => current,
        disconnectedMessage: "Disconnected",
      });
    }
    await expect(dispatchAfterReconnect(host(false, [tightened]))).rejects.toThrow(
      PROFILE_NODE_ACCESS_UPDATE_MESSAGE,
    );
    const current = host(true, null);
    await expect(dispatchAfterReconnect(current)).resolves.toBe(current);
  }

  it.each([
    {
      name: "refuses an unknown profile in a readable list",
      check: () =>
        expect(verify("removed", { agentProfiles: [plain] })).rejects.toThrow(
          PROFILE_NODE_ACCESS_UNVERIFIED_MESSAGE,
        ),
    },
    {
      name: "refuses an account-scoped alias of a chat-only profile",
      check: () =>
        expect(
          verify("shared-profile/claude-work/chat", {
            providers: { "claude-work": { extends: "claude", label: "Work" } },
            agentProfiles: [{ ...restrictedWorkflow(), id: "shared-profile/claude/chat" }],
          }),
        ).rejects.toThrow(PROFILE_NODE_ACCESS_UPDATE_MESSAGE),
    },
    {
      name: "refreshes a cached plain profile after the Host restricts it",
      check: () => {
        const queryClient = new QueryClient();
        queryClient.setQueryData(daemonConfigQueryKey("srv"), { agentProfiles: [plain] });
        return expect(
          verify(plain.id, { agentProfiles: [tightened] }, { queryClient }),
        ).rejects.toThrow(PROFILE_NODE_ACCESS_UPDATE_MESSAGE);
      },
    },
    {
      name: "refuses a restricted legacy binding even with a plain local copy",
      check: () =>
        expect(
          verify("legacy-chat", {
            providers: { claude: { enabled: true } },
            agentProfiles: [{ ...plain, id: "legacy-chat", provider: "claude" }],
            sharedProviderPreferences: legacyPreferences(restrictedWorkflow()),
          }),
        ).rejects.toThrow(PROFILE_NODE_ACCESS_UPDATE_MESSAGE),
    },
    { name: "checks both destinations before creating a successor", check: checkSuccessors },
    {
      name: "uses live installation policy and refuses when unavailable",
      check: checkInstallation,
    },
    { name: "verifies the client that will dispatch after reconnect", check: checkReconnect },
  ])("$name", async ({ check }) => {
    await check();
  });
});
