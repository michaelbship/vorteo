import { DatabaseSync } from "node:sqlite";
import { ReplicaCache } from "@/runtime/replica-cache";
import {
  createSqliteReplicaRowStore,
  type ReplicaSqliteConnection,
  type SqliteValue,
} from "@/runtime/replica-cache/row-store-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type {
  DaemonClient,
  WorkspaceLabelListPayload,
} from "@getpaseo/client/internal/daemon-client";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import {
  normalizeProjectDescriptor,
  normalizeWorkspaceDescriptor,
  useSessionStore,
} from "@/stores/session-store";
import { normalizeAgentSnapshot, projectAgentSnapshot } from "@/utils/agent-snapshots";
import { deriveProjectPlacementFromCwd } from "@/utils/project-placement";
import { selectWorkspaceDirectoryServerIds } from "@/stores/session-store-hooks/selectors";
import { useWorkspaceLabels } from "@/workspace-labels";
import type { DirectoryCheckpoint, DirectoryReplicaMutation } from "@/runtime/replica-cache";
import {
  DirectoryRefreshSupersededError,
  DirectorySync,
  type DirectoryCheckpointStorage,
} from "./index";

import { subscriptionFixture } from "../subscription-fixture";

type WorkspaceFetchResult = Awaited<ReturnType<DaemonClient["fetchWorkspaces"]>>;
type ProjectListResult = Awaited<ReturnType<DaemonClient["listProjects"]>>;
type AgentFetchResult = Awaited<ReturnType<DaemonClient["fetchAgents"]>>;
type WorkspaceScriptsResult = Awaited<ReturnType<DaemonClient["listWorkspaceScripts"]>>;

class FakeDirectoryClient {
  supportsBackgroundWorkspaces(): boolean {
    return false;
  }

  pagedAgentSync = false;
  supportsAgentDirectoryPagedSync(): boolean {
    return this.pagedAgentSync;
  }

  supportsWorkspaceLabels = false;
  listWorkspaceLabelsCalls = 0;
  fetchAgentsCalls = 0;
  observeAgentsCalls = 0;
  lastAgentOptions: unknown;
  fetchWorkspacesCalls = 0;
  observeWorkspacesCalls = 0;
  lastWorkspaceOptions: unknown;
  listProjectsCalls = 0;
  lastProjectOptions: unknown;
  projectResult: ProjectListResult | null = null;
  readonly listSnapshots: Promise<unknown>[] = [];
  private pendingAgentFetch: Promise<AgentFetchResult> | null = null;
  private pendingWorkspaceFetch: Promise<WorkspaceFetchResult> | null = null;
  private pendingProjectFetch: Promise<ProjectListResult> | null = null;
  private readonly handlers = new Map<
    SessionOutboundMessage["type"],
    Set<(message: SessionOutboundMessage) => void>
  >();

  on<TType extends SessionOutboundMessage["type"]>(
    type: TType,
    handler: (message: Extract<SessionOutboundMessage, { type: TType }>) => void,
  ): () => void {
    const handlers = this.handlers.get(type) ?? new Set();
    const registered = handler as unknown as (message: SessionOutboundMessage) => void;
    handlers.add(registered);
    this.handlers.set(type, handlers);
    return () => handlers.delete(registered);
  }

  emit<TType extends SessionOutboundMessage["type"]>(
    message: Extract<SessionOutboundMessage, { type: TType }>,
  ): void {
    for (const handler of this.handlers.get(message.type) ?? []) handler(message);
  }

  holdWorkspaceFetch(): (result: WorkspaceFetchResult) => void {
    let complete!: (result: WorkspaceFetchResult) => void;
    this.pendingWorkspaceFetch = new Promise((resolve) => {
      complete = resolve;
    });
    return complete;
  }

  holdAgentFetch(): (result: AgentFetchResult) => void {
    let complete!: (result: AgentFetchResult) => void;
    this.pendingAgentFetch = new Promise((resolve) => {
      complete = resolve;
    });
    return complete;
  }

  holdProjectFetch(): (result: ProjectListResult) => void {
    let complete!: (result: ProjectListResult) => void;
    this.pendingProjectFetch = new Promise((resolve) => {
      complete = resolve;
    });
    return complete;
  }

  async fetchAgents(options?: unknown): Promise<Awaited<ReturnType<DaemonClient["fetchAgents"]>>> {
    this.fetchAgentsCalls += 1;
    this.lastAgentOptions = options;
    if (this.pendingAgentFetch) {
      const pending = this.pendingAgentFetch;
      this.pendingAgentFetch = null;
      return pending;
    }
    return {
      requestId: "agents",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    };
  }

  async fetchWorkspaces(options?: unknown): Promise<WorkspaceFetchResult> {
    this.fetchWorkspacesCalls += 1;
    this.lastWorkspaceOptions = options;
    if (this.pendingWorkspaceFetch) {
      const pending = this.pendingWorkspaceFetch;
      this.pendingWorkspaceFetch = null;
      return pending;
    }
    return {
      requestId: "workspaces",
      entries: [],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    };
  }

  async listProjects(options?: unknown): Promise<ProjectListResult> {
    this.listProjectsCalls += 1;
    this.lastProjectOptions = options;
    if (this.pendingProjectFetch) {
      const pending = this.pendingProjectFetch;
      this.pendingProjectFetch = null;
      return pending;
    }
    if (this.projectResult) return this.projectResult;
    return {
      requestId: "projects",
      projects: [
        {
          projectId: "project-1",
          projectKey: "remote:github.com/acme/app",
          projectDisplayName: "acme/app",
          projectRootPath: "/repo/app",
          projectKind: "git",
        },
      ],
    };
  }

  observeAgents(options: Parameters<DaemonClient["observeAgents"]>[0]) {
    this.observeAgentsCalls += 1;
    const subscription = subscriptionFixture(
      this.fetchAgents({ ...options, subscribe: {} }),
      (receive) => this.on("agent_update", receive),
    );
    this.listSnapshots.push(subscription.ready);
    return subscription;
  }

  observeWorkspaces(options: Parameters<DaemonClient["observeWorkspaces"]>[0]) {
    this.observeWorkspacesCalls += 1;
    const subscription = subscriptionFixture(this.fetchWorkspaces(options), (receive) =>
      this.on("workspace_update", receive),
    );
    this.listSnapshots.push(subscription.ready);
    return subscription;
  }

  observeEvents(events: readonly SessionOutboundMessage["type"][]) {
    return subscriptionFixture(Promise.resolve({ events }), (receive) => {
      const stops = events.map((event) => this.on(event, receive));
      return () => stops.forEach((stop) => stop());
    });
  }

  observeWorkspaceLabels() {
    return subscriptionFixture(this.listWorkspaceLabels(), () => () => {});
  }

  async listWorkspaceLabels(): Promise<WorkspaceLabelListPayload> {
    this.listWorkspaceLabelsCalls += 1;
    return {
      requestId: "workspace-labels",
      labels: [{ name: "Urgent", color: "red", explicitColor: true }],
      sync: { mode: "snapshot", removals: [], generation: "generation-1", headSeq: 0 },
    };
  }

  listWorkspaceScriptsCalls = 0;
  workspaceScripts: WorkspaceScriptsResult["scripts"] = [];

  async listWorkspaceScripts(workspaceId: string): Promise<WorkspaceScriptsResult> {
    this.listWorkspaceScriptsCalls += 1;
    return { requestId: "scripts", workspaceId, scripts: this.workspaceScripts, error: null };
  }

  getLastServerInfoMessage() {
    return this.supportsWorkspaceLabels ? { features: { workspaceLabels: true } } : null;
  }
}

const serverIds = new Set<string>();

function createDirectory(
  serverId: string,
  options?: { workspaceLabels?: boolean },
): {
  client: FakeDirectoryClient;
  directory: DirectorySync;
} {
  serverIds.add(serverId);
  const client = new FakeDirectoryClient();
  client.supportsWorkspaceLabels = options?.workspaceLabels === true;
  const directory = new DirectorySync(serverId, {
    onAgentStoppedRunning: () => undefined,
    markAgentLoading: () => undefined,
    markAgentReady: () => undefined,
    markAgentError: () => undefined,
  });
  directory.connectionChanged({
    client: client as unknown as DaemonClient,
    status: "online",
    source: { clientGeneration: 1, connectionEpoch: 1 },
  });
  return { client, directory };
}

function createAgent(serverId: string, id: string) {
  return {
    ...normalizeAgentSnapshot(
      {
        id,
        provider: "codex",
        cwd: "/repo",
        model: null,
        createdAt: "2026-08-26T00:00:00.000Z",
        updatedAt: "2026-08-26T00:00:00.000Z",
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
        currentModeId: null,
        availableModes: [],
        pendingPermissions: [],
        persistence: null,
        title: "Cached",
        labels: {},
      },
      serverId,
    ),
    projectPlacement: null,
  };
}

function createWorkspaceEntry(id: string): WorkspaceFetchResult["entries"][number] {
  return {
    id,
    projectId: "snapshot-project",
    projectDisplayName: "Snapshot project",
    projectRootPath: "/repo",
    workspaceDirectory: `/repo/${id}`,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: id,
    status: "done",
    statusEnteredAt: null,
    activityAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

afterEach(() => {
  for (const serverId of serverIds) useSessionStore.getState().clearSession(serverId);
  serverIds.clear();
  useWorkspaceLabels.setState({ hosts: {} });
});

describe("DirectorySync session readiness", () => {
  it("restores the cached directory before network demand", async () => {
    const serverId = "offline-cached-directory";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const cachedWorkspace = normalizeWorkspaceDescriptor({
      id: "cached-workspace",
      projectId: "cached-project",
      projectDisplayName: "Cached project",
      projectRootPath: "/repo/cached",
      workspaceDirectory: "/repo/cached",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "cached",
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    });
    const cachedProject = normalizeProjectDescriptor({
      projectId: "cached-project",
      projectDisplayName: "Cached project",
      projectRootPath: "/repo/cached",
      projectKind: "git",
    });
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map([[cachedWorkspace.id, cachedWorkspace]]),
          projects: new Map([[cachedProject.projectId, cachedProject]]),
        }),
        commitDirectoryMutations: () => undefined,
      },
    );
    useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient, 1);

    await directory.restoreCachedDirectory();

    expect(
      useSessionStore.getState().sessions[serverId]?.workspaces.get(cachedWorkspace.id),
    ).toEqual(cachedWorkspace);
    expect(selectWorkspaceDirectoryServerIds(useSessionStore.getState(), [serverId])).toEqual([
      serverId,
    ]);
    expect(client.fetchAgentsCalls).toBe(0);
    expect(client.fetchWorkspacesCalls).toBe(0);
    directory.dispose();
  });

  it("prepares a cached agent workspace route without sidebar demand", async () => {
    const serverId = "cached-agent-route";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const cachedAgent = createAgent(serverId, "agent-1");
    const cachedWorkspace = normalizeWorkspaceDescriptor({
      id: "workspace-1",
      projectId: "project-1",
      projectDisplayName: "Paseo",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    });
    cachedAgent.workspaceId = cachedWorkspace.id;
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => cachedAgent,
        readWorkspace: async () => ({ workspace: cachedWorkspace }),
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map(),
          projects: new Map(),
        }),
        commitDirectoryMutations: () => undefined,
      },
    );
    useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient, 1);

    await directory.prepareAgentRoute(cachedAgent.id);

    const session = useSessionStore.getState().sessions[serverId];
    expect(session?.hasHydratedAgents).toBe(false);
    expect(session?.hasWorkspaceDirectorySnapshot).toBe(false);
    expect(session?.agents.get(cachedAgent.id)).toEqual(cachedAgent);
    expect(session?.workspaces.get(cachedWorkspace.id)).toEqual(cachedWorkspace);
    expect(client.fetchAgentsCalls).toBe(0);
    expect(client.fetchWorkspacesCalls).toBe(0);
    directory.dispose();
  });

  it("persists accepted script status updates through the directory owner", async () => {
    const serverId = "script-status-owner";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const commits: DirectoryReplicaMutation[][] = [];
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map(),
          projects: new Map(),
        }),
        commitDirectoryMutations: (_serverId, mutations) => commits.push([...mutations]),
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const workspace = normalizeWorkspaceDescriptor({
      id: "workspace-1",
      projectId: "project-1",
      projectDisplayName: "Paseo",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      status: "running",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });
    directory.setDemand({}, true);
    await directory.refreshDemand();
    directory.acceptWorkspaces([workspace]);
    commits.length = 0;

    client.emit({
      type: "script_status_update",
      payload: {
        workspaceId: workspace.id,
        scripts: [
          {
            scriptName: "web",
            type: "service",
            hostname: "web.paseo.localhost",
            port: 3000,
            proxyUrl: "http://web.paseo.localhost:6767",
            lifecycle: "running",
            health: "healthy",
            exitCode: null,
            terminalId: null,
          },
        ],
      },
    });

    expect(
      useSessionStore.getState().sessions[serverId]?.workspaces.get(workspace.id)?.scripts[0]
        ?.lifecycle,
    ).toBe("running");
    const persisted = commits
      .flat()
      .find(
        (
          mutation,
        ): mutation is Extract<DirectoryReplicaMutation, { kind: "workspace"; type: "upsert" }> =>
          mutation.kind === "workspace" &&
          mutation.type === "upsert" &&
          mutation.id === workspace.id,
      );
    expect(persisted?.value.scripts[0]?.lifecycle).toBe("running");
    directory.dispose();
  });

  it("keeps a workspace's script status live without demanding the directory", async () => {
    const serverId = "script-status-demand";
    const { client, directory } = createDirectory(serverId);
    useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient, 1);
    const workspace = normalizeWorkspaceDescriptor({
      ...createWorkspaceEntry("workspace-1"),
      scripts: [],
    });
    directory.acceptWorkspaces([workspace]);
    const script = {
      scriptName: "worker",
      type: "script" as const,
      hostname: "worker.paseo.localhost",
      port: null,
      proxyUrl: null,
      lifecycle: "running" as const,
      health: null,
      exitCode: null,
      terminalId: "terminal-1",
    };
    const lifecycle = () =>
      useSessionStore.getState().sessions[serverId]?.workspaces.get(workspace.id)?.scripts[0]
        ?.lifecycle;
    client.workspaceScripts = [script];
    const source = {};

    directory.setScriptStatusDemand(source, workspace.id);

    await expect.poll(lifecycle).toBe("running");
    client.emit({
      type: "script_status_update",
      payload: { workspaceId: workspace.id, scripts: [{ ...script, lifecycle: "stopped" }] },
    });
    expect(lifecycle()).toBe("stopped");
    expect(client.fetchAgentsCalls).toBe(0);
    expect(client.fetchWorkspacesCalls).toBe(0);

    directory.setScriptStatusDemand(source, null);
    client.emit({
      type: "script_status_update",
      payload: { workspaceId: workspace.id, scripts: [script] },
    });
    expect(lifecycle()).toBe("stopped");
    directory.dispose();
  });

  it("subscribes to live agent updates when the directory is demanded", async () => {
    const serverId = "demanded-directory-subscription";
    const { client, directory } = createDirectory(serverId);
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });

    await directory.refreshAll();

    expect(client.lastAgentOptions).toMatchObject({ subscribe: {} });
    directory.dispose();
  });

  it("coalesces overlapping route and full-directory demand", async () => {
    const serverId = "coalesced-directory-demand";
    const { client, directory } = createDirectory(serverId);
    const releaseAgents = client.holdAgentFetch();
    const releaseWorkspaces = client.holdWorkspaceFetch();
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });

    directory.setAgentRouteDemand(["agent-1"]);
    directory.setDemand({}, true);
    await expect.poll(() => client.fetchAgentsCalls).toBe(1);
    await expect.poll(() => client.fetchWorkspacesCalls).toBe(1);

    releaseAgents({
      requestId: "agents",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    releaseWorkspaces({
      requestId: "workspaces",
      entries: [],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    await directory.refreshDemand();

    expect(client.fetchAgentsCalls).toBe(1);
    expect(client.fetchWorkspacesCalls).toBe(1);
    directory.dispose();
  });

  it.each([
    ["full", "before"],
    ["full", "after"],
    ["route", "before"],
    ["route", "after"],
  ] as const)(
    "restores live directory updates when %s demand returns %s refresh completion",
    async (demand, timing) => {
      const serverId = `released-directory-${demand}-${timing}`;
      const { client, directory } = createDirectory(serverId);
      const store = useSessionStore.getState();
      store.initializeSession(serverId, client as unknown as DaemonClient, 1);
      store.updateSessionServerInfo(serverId, {
        serverId,
        hostname: null,
        version: "test",
        features: { workspaceMultiplicity: true, projectList: true },
      });
      const source = {};
      function setDemand(demanded: boolean): void {
        if (demand === "full") directory.setDemand(source, demanded);
        else directory.setAgentRouteDemand(demanded ? ["agent-1"] : []);
      }
      const releaseProjects = client.holdProjectFetch();
      const projects: ProjectListResult = { requestId: "projects", projects: [] };

      try {
        setDemand(true);
        const refresh = directory.refreshDemand();
        await expect
          .poll(() => [client.observeAgentsCalls, client.observeWorkspacesCalls])
          .toEqual([1, 1]);

        await Promise.all(client.listSnapshots);
        setDemand(false);
        if (timing === "before") setDemand(true);
        releaseProjects(projects);
        await refresh;
        if (timing === "after") setDemand(true);

        await expect
          .poll(() => [client.observeAgentsCalls, client.observeWorkspacesCalls])
          .toEqual([2, 2]);
        client.emit({
          type: "agent_update",
          payload: {
            kind: "upsert",
            agent: {
              ...projectAgentSnapshot(createAgent(serverId, "agent-1")),
              title: "Live title",
            },
            project: deriveProjectPlacementFromCwd("/repo"),
          },
        });
        client.emit({
          type: "workspace_update",
          payload: {
            kind: "upsert",
            workspace: { ...createWorkspaceEntry("workspace-1"), name: "Live workspace" },
          },
        });

        await expect
          .poll(() => {
            const session = useSessionStore.getState().sessions[serverId];
            return [
              session.agents.get("agent-1")?.title,
              session.workspaces.get("workspace-1")?.name,
            ];
          })
          .toEqual(["Live title", "Live workspace"]);
      } finally {
        directory.dispose();
      }
    },
  );

  it("publishes cached directory data before the authoritative request completes", async () => {
    const serverId = "cached-directory";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const releaseNetwork = client.holdWorkspaceFetch();
    let cacheReads = 0;
    const cachedWorkspace = normalizeWorkspaceDescriptor({
      id: "cached-workspace",
      projectId: "cached-project",
      projectDisplayName: "Cached project",
      projectRootPath: "/repo/cached",
      workspaceDirectory: "/repo/cached",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "cached",
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    });
    const cachedProject = normalizeProjectDescriptor({
      projectId: "cached-project",
      projectDisplayName: "Cached project",
      projectRootPath: "/repo/cached",
      projectKind: "git",
    });
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: async () => {
          cacheReads += 1;
          return {
            agents: new Map(),
            workspaces: new Map([[cachedWorkspace.id, cachedWorkspace]]),
            projects: new Map([[cachedProject.projectId, cachedProject]]),
          };
        },
        commitDirectoryMutations: () => undefined,
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });

    const refresh = directory.refreshWorkspaces();
    await expect.poll(() => client.fetchWorkspacesCalls).toBe(1);

    expect(cacheReads).toBe(1);
    expect(
      useSessionStore.getState().sessions[serverId]?.workspaces.get("cached-workspace")?.name,
    ).toBe("cached");

    releaseNetwork({
      requestId: "workspaces",
      entries: [],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    await refresh;
    expect(useSessionStore.getState().sessions[serverId]?.workspaces.size).toBe(0);
    directory.dispose();
  });

  it("reconciles workspace changes on top of the accepted cached baseline", async () => {
    const serverId = "cached-workspace-changes";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const cachedWorkspace = normalizeWorkspaceDescriptor({
      id: "cached-workspace",
      projectId: "cached-project",
      projectDisplayName: "Cached project",
      projectRootPath: "/repo/cached",
      workspaceDirectory: "/repo/cached",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "cached",
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    });
    const cachedProject = normalizeProjectDescriptor({
      projectId: "cached-project",
      projectDisplayName: "Cached project",
      projectRootPath: "/repo/cached",
      projectKind: "git",
    });
    const releaseNetwork = client.holdWorkspaceFetch();
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map([[cachedWorkspace.id, cachedWorkspace]]),
          projects: new Map([[cachedProject.projectId, cachedProject]]),
          checkpoint: { workspaces: { generation: "g", afterSeq: 7 } },
        }),
        commitDirectoryMutations: () => undefined,
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true, directorySync: true, projectList: true },
    });

    const refresh = directory.refreshWorkspaces();
    await expect.poll(() => client.fetchWorkspacesCalls).toBe(1);
    releaseNetwork({
      requestId: "workspaces",
      entries: [],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      sync: { generation: "g", headSeq: 7, mode: "changes", removals: [] },
    });
    await refresh;

    expect(client.lastWorkspaceOptions).toMatchObject({
      sync: { generation: "g", afterSeq: 7 },
    });
    expect(useSessionStore.getState().sessions[serverId]?.workspaces.has(cachedWorkspace.id)).toBe(
      true,
    );
    directory.dispose();
  });

  it("reads a snapshot over cached agents instead of resuming a saved agent cursor", async () => {
    const serverId = "cached-agent-changes";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    client.pagedAgentSync = true;
    const cachedAgent = createAgent(serverId, "cached-agent");
    const releaseNetwork = client.holdAgentFetch();
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map([[cachedAgent.id, cachedAgent]]),
          workspaces: new Map(),
          projects: new Map(),
          checkpoint: { agents: { generation: "g", afterSeq: 7 } },
        }),
        commitDirectoryMutations: () => undefined,
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true, directorySync: true },
    });

    const refresh = directory.refreshAgents();
    await expect.poll(() => client.fetchAgentsCalls).toBe(1);
    releaseNetwork({
      requestId: "agents",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      sync: { generation: "g", headSeq: 7, mode: "snapshot", removals: [] },
    });
    await refresh;

    // Cached rows lack pending permissions, modes and usage, so a resume would keep them that way.
    expect(client.lastAgentOptions).toMatchObject({ pagedSync: true });
    expect(client.lastAgentOptions).toHaveProperty("sync", {});
    directory.dispose();
  });

  it("does not use a cached checkpoint when the corresponding cache read loses its race", async () => {
    const serverId = "late-directory-cache";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    let releaseCache!: (
      value: Awaited<ReturnType<DirectoryCheckpointStorage["readDirectory"]>>,
    ) => void;
    const cacheRead = new Promise<Awaited<ReturnType<DirectoryCheckpointStorage["readDirectory"]>>>(
      (resolve) => {
        releaseCache = resolve;
      },
    );
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: () => cacheRead,
        commitDirectoryMutations: () => undefined,
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true, directorySync: true },
    });

    directory.setAgentRouteDemand(["agent-1"]);
    await directory.refreshDemand();
    const refresh = directory.refreshWorkspaces();
    await Promise.resolve();
    client.emit({
      type: "workspace_update",
      payload: { kind: "remove", id: "deleted-live" },
    });
    releaseCache({
      agents: new Map(),
      workspaces: new Map(),
      projects: new Map(),
      checkpoint: { workspaces: { generation: "stale", afterSeq: 99 } },
    });
    await refresh;

    expect(client.lastWorkspaceOptions).not.toHaveProperty("sync.generation");
    directory.dispose();
  });

  it("does not resurrect an agent deleted while its targeted cache row is loading", async () => {
    const serverId = "late-agent-cache";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const cachedAgent = {
      ...normalizeAgentSnapshot(
        {
          id: "agent-1",
          provider: "codex",
          cwd: "/repo",
          model: null,
          createdAt: "2026-08-26T00:00:00.000Z",
          updatedAt: "2026-08-26T00:00:00.000Z",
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
          currentModeId: null,
          availableModes: [],
          pendingPermissions: [],
          persistence: null,
          title: "Cached",
          labels: {},
        },
        serverId,
      ),
      projectPlacement: null,
    };
    let releaseAgent!: (agent: typeof cachedAgent) => void;
    const agentRead = new Promise<typeof cachedAgent>((resolve) => {
      releaseAgent = resolve;
    });
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: () => agentRead,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map(),
          projects: new Map(),
        }),
        commitDirectoryMutations: () => undefined,
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient, 1);

    const load = directory.loadCachedAgent(cachedAgent.id);
    directory.removeAgent(cachedAgent.id);
    releaseAgent(cachedAgent);
    await load;

    expect(useSessionStore.getState().sessions[serverId]?.agents.has(cachedAgent.id)).toBe(false);
    directory.dispose();
  });

  it("does not resurrect an agent removed by an authoritative snapshot while cache loads", async () => {
    const serverId = "late-agent-authoritative-snapshot";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const cachedAgent = createAgent(serverId, "agent-1");
    const releaseNetwork = client.holdAgentFetch();
    let releaseAgent!: (agent: typeof cachedAgent) => void;
    const agentRead = new Promise<typeof cachedAgent>((resolve) => {
      releaseAgent = resolve;
    });
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: () => agentRead,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map(),
          projects: new Map(),
        }),
        commitDirectoryMutations: () => undefined,
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { directorySync: true, workspaceMultiplicity: true },
    });

    const refresh = directory.refreshAgents();
    const load = directory.loadCachedAgent(cachedAgent.id);
    releaseNetwork({
      requestId: "authoritative-snapshot",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    await refresh;
    releaseAgent(cachedAgent);
    await load;

    expect(useSessionStore.getState().sessions[serverId]?.agents.has(cachedAgent.id)).toBe(false);
    directory.dispose();
  });
  it("waits for workspace capability metadata before choosing the workspace protocol", async () => {
    const serverId = "workspace-metadata";
    const { client, directory } = createDirectory(serverId);

    const refresh = directory.refreshWorkspaces({ subscribe: true });
    await Promise.resolve();
    expect(client.fetchWorkspacesCalls).toBe(0);

    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    await Promise.resolve();
    expect(client.fetchWorkspacesCalls).toBe(0);

    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });
    await refresh;

    expect(client.fetchWorkspacesCalls).toBe(1);
    expect(useSessionStore.getState().sessions[serverId]?.hasHydratedWorkspaces).toBe(true);
    directory.dispose();
  });

  it("keeps empty projects visible when a sync-capable daemon lacks the project list channel", async () => {
    const serverId = "legacy-empty-project";
    const { client, directory } = createDirectory(serverId);
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true, directorySync: true },
    });
    const emptyProject = {
      projectId: "empty-project",
      projectDisplayName: "Empty project",
      projectRootPath: "/repo/empty",
      projectKind: "non_git" as const,
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const complete = client.holdWorkspaceFetch();
      const refresh = directory.refreshWorkspaces({ subscribe: attempt === 0 });
      await expect.poll(() => client.fetchWorkspacesCalls).toBe(attempt + 1);
      const options = client.lastWorkspaceOptions;
      const usesSync = typeof options === "object" && options !== null && "sync" in options;
      complete({
        requestId: "workspaces",
        entries: [],
        emptyProjects: usesSync ? [] : [emptyProject],
        pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      });
      await refresh;
      expect(
        useSessionStore.getState().sessions[serverId]?.projects.get("empty-project"),
      ).toMatchObject(emptyProject);
    }
    await directory.refreshWorkspaces();
    expect(useSessionStore.getState().sessions[serverId]?.projects.has("empty-project")).toBe(
      false,
    );
    expect(client.listProjectsCalls).toBe(0);
    directory.dispose();
  });

  it("fetches the project descriptor channel when the daemon advertises it", async () => {
    const serverId = "project-list";
    const { client, directory } = createDirectory(serverId);
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true, projectList: true },
    });

    await directory.refreshWorkspaces();

    expect(client.listProjectsCalls).toBe(1);
    expect(useSessionStore.getState().sessions[serverId]?.projects.get("project-1")).toMatchObject({
      projectId: "project-1",
      projectKey: "remote:github.com/acme/app",
    });
    directory.dispose();
  });

  it("merges project changes from the existing list RPC and advances its cursor", async () => {
    const serverId = "project-list-sequence";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const writes: Array<{
      mutations: readonly DirectoryReplicaMutation[];
      checkpoint: unknown;
    }> = [];
    const cachedProjects = [
      normalizeProjectDescriptor({
        projectId: "project-1",
        projectDisplayName: "Old name",
        projectRootPath: "/repo/one",
        projectKind: "git",
      }),
      normalizeProjectDescriptor({
        projectId: "project-2",
        projectDisplayName: "Removed",
        projectRootPath: "/repo/two",
        projectKind: "git",
      }),
      normalizeProjectDescriptor({
        projectId: "untouched-project",
        projectDisplayName: "Untouched",
        projectRootPath: "/repo/untouched",
        projectKind: "git",
      }),
    ];
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map(),
          workspaces: new Map(),
          projects: new Map(cachedProjects.map((project) => [project.projectId, project])),
          checkpoint: { projects: { generation: "generation", afterSeq: 4 } },
        }),
        commitDirectoryMutations: (_serverId, mutations, checkpoint) =>
          writes.push({ mutations: [...mutations], checkpoint }),
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true, projectList: true, directorySync: true },
    });
    client.projectResult = {
      requestId: "projects",
      projects: [
        {
          projectId: "project-1",
          projectDisplayName: "New name",
          projectRootPath: "/repo/one",
          projectKind: "git",
          syncSeq: 5,
        },
      ],
      sync: {
        generation: "generation",
        headSeq: 6,
        mode: "changes",
        removals: [{ id: "project-2", seq: 6 }],
      },
    };

    await directory.refreshWorkspaces();

    expect(client.lastProjectOptions).toEqual({
      sync: { generation: "generation", afterSeq: 4 },
    });
    const projects = useSessionStore.getState().sessions[serverId]?.projects;
    expect(Array.from(projects?.keys() ?? [])).toEqual(["project-1", "untouched-project"]);
    expect(projects?.get("project-1")?.projectDisplayName).toBe("New name");
    expect(writes.map(({ checkpoint }) => checkpoint)).toContainEqual({
      projects: { generation: "generation", afterSeq: 6 },
    });
    const writtenProjectIds = writes
      .flatMap(({ mutations }) => mutations)
      .filter((mutation) => mutation.kind === "project")
      .map((mutation) => mutation.id);
    expect(writtenProjectIds).toEqual(["project-1", "project-2"]);
    expect(writtenProjectIds).not.toContain("untouched-project");
    directory.dispose();
  });

  it.each(["projects", "workspaces"] as const)(
    "requests projects and workspaces together and commits once when %s responds first",
    async (firstResponse) => {
      const serverId = `parallel-directory-${firstResponse}`;
      const { client, directory } = createDirectory(serverId);
      const store = useSessionStore.getState();
      store.initializeSession(serverId, client as unknown as DaemonClient, 1);
      store.updateSessionServerInfo(serverId, {
        serverId,
        hostname: null,
        version: "test",
        features: { workspaceMultiplicity: true, projectList: true },
      });
      const releaseProjects = client.holdProjectFetch();
      const releaseWorkspaces = client.holdWorkspaceFetch();
      const project = {
        projectId: "parallel-project",
        projectDisplayName: "Project baseline",
        projectRootPath: "/repo/parallel",
        projectKind: "git" as const,
      };
      const projects: ProjectListResult = { requestId: "projects", projects: [project] };
      const workspaces: WorkspaceFetchResult = {
        requestId: "workspaces",
        entries: [createWorkspaceEntry("parallel-workspace")],
        emptyProjects: [{ ...project, projectDisplayName: "Newer workspace overlay" }],
        pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      };
      const refresh = directory.refreshWorkspaces();
      try {
        await expect.poll(() => client.listProjectsCalls).toBe(1);
        await expect.poll(() => client.fetchWorkspacesCalls).toBe(1);
        if (firstResponse === "projects") releaseProjects(projects);
        else releaseWorkspaces(workspaces);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(useSessionStore.getState().sessions[serverId].workspaces.size).toBe(0);
        expect(useSessionStore.getState().sessions[serverId].projects.size).toBe(0);
        releaseProjects(projects);
        releaseWorkspaces(workspaces);
        await refresh;
        const session = useSessionStore.getState().sessions[serverId];
        expect(session.workspaces.has("parallel-workspace")).toBe(true);
        expect(session.projects.get(project.projectId)?.projectDisplayName).toBe(
          "Newer workspace overlay",
        );
      } finally {
        releaseProjects(projects);
        releaseWorkspaces(workspaces);
        await refresh;
        directory.dispose();
      }
    },
  );

  it("keeps the accepted baseline when an old connection finishes its workspace request", async () => {
    const serverId = "superseded-workspace-baseline";
    const { client, directory } = createDirectory(serverId);
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true, directorySync: true },
    });
    directory.acceptWorkspaces([normalizeWorkspaceDescriptor(createWorkspaceEntry("retained"))]);
    const release = client.holdWorkspaceFetch();
    const refresh = directory.refreshWorkspaces();
    const rejected = expect(refresh).rejects.toBeInstanceOf(DirectoryRefreshSupersededError);
    await expect.poll(() => client.fetchWorkspacesCalls).toBe(1);
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 2 },
    });
    release({
      requestId: "old-empty-snapshot",
      entries: [],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      sync: { generation: "g", headSeq: 7, mode: "snapshot", removals: [] },
    });
    await rejected;
    expect([...useSessionStore.getState().sessions[serverId].workspaces.keys()]).toEqual([
      "retained",
    ]);
    directory.dispose();
  });

  it("rejects a session wait on disconnect so the reconnect can refresh", async () => {
    const serverId = "session-wait-reconnect";
    const { client, directory } = createDirectory(serverId);
    const staleRefresh = directory.refreshAgents();
    await Promise.resolve();

    directory.connectionChanged({
      client: null,
      status: "offline",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    await expect(staleRefresh).rejects.toBeInstanceOf(DirectoryRefreshSupersededError);

    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 2 },
    });
    const currentRefresh = directory.refreshAgents();
    useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient, 1);
    await currentRefresh;

    expect(client.fetchAgentsCalls).toBe(1);
    directory.dispose();
  });

  it("buffers workspace and project updates in the same hydration transaction", async () => {
    const serverId = "workspace-project-transaction";
    const { client, directory } = createDirectory(serverId);
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });
    const completeFetch = client.holdWorkspaceFetch();

    directory.setDemand({}, true);
    const refresh = directory.refreshDemand();
    await expect.poll(() => client.fetchWorkspacesCalls).toBe(1);
    client.emit({
      type: "workspace_update",
      payload: {
        kind: "remove",
        id: "removed-workspace",
        emptyProject: {
          projectId: "workspace-project",
          projectDisplayName: "Project from workspace update",
          projectRootPath: "/repo/workspace-project",
          projectKind: "git",
        },
      },
    });
    client.emit({
      type: "project.update",
      payload: {
        kind: "upsert",
        project: {
          projectId: "snapshot-project",
          projectDisplayName: "Renamed during hydration",
          projectRootPath: "/moved/snapshot-project",
          projectKind: "directory",
        },
      },
    });
    client.emit({
      type: "workspace_update",
      payload: {
        kind: "upsert",
        workspace: { ...createWorkspaceEntry("updated-workspace"), name: "Live name" },
      },
    });
    completeFetch({
      requestId: "workspaces",
      entries: [
        createWorkspaceEntry("removed-workspace"),
        createWorkspaceEntry("updated-workspace"),
      ],
      emptyProjects: [
        {
          projectId: "snapshot-project",
          projectDisplayName: "Stale snapshot project",
          projectRootPath: "/repo/snapshot-project",
          projectKind: "git",
        },
      ],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    await refresh;

    const projects = useSessionStore.getState().sessions[serverId]?.projects;
    expect(Array.from(projects?.keys() ?? [])).toEqual(["snapshot-project", "workspace-project"]);
    expect(projects?.get("snapshot-project")).toMatchObject({
      projectDisplayName: "Renamed during hydration",
      projectRootPath: "/moved/snapshot-project",
      projectKind: "directory",
    });
    expect(projects?.get("workspace-project")).toMatchObject({
      projectDisplayName: "Project from workspace update",
    });
    expect(
      [...useSessionStore.getState().sessions[serverId].workspaces.values()].map(
        ({ id, name }) => ({ id, name }),
      ),
    ).toEqual([{ id: "updated-workspace", name: "Live name" }]);
    directory.dispose();
  });

  it("ignores passive project events before directory demand", async () => {
    const serverId = "project-before-workspace-hydration";
    const { client, directory } = createDirectory(serverId);
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });

    client.emit({
      type: "project.update",
      payload: {
        kind: "upsert",
        project: {
          projectId: "early-project",
          projectDisplayName: "Early project",
          projectRootPath: "/repo/early-project",
          projectKind: "git",
        },
      },
    });

    expect(useSessionStore.getState().sessions[serverId]?.hasHydratedWorkspaces).toBe(false);

    await directory.refreshWorkspaces({ subscribe: true });

    expect(useSessionStore.getState().sessions[serverId]?.hasHydratedWorkspaces).toBe(true);
    expect(useSessionStore.getState().sessions[serverId]?.projects.has("early-project")).toBe(
      false,
    );
    directory.dispose();
  });
});

function createSqliteCache() {
  const database = new DatabaseSync(":memory:");
  let beforeRead = async () => {};
  const connection: ReplicaSqliteConnection = {
    async exec(sql) {
      database.exec(sql);
    },
    async run(sql, params = []) {
      database.prepare(sql).run(...params);
    },
    async all<Row>(sql: string, params: readonly SqliteValue[] = []) {
      const rows = database.prepare(sql).all(...params) as Row[];
      if (sql.includes("FROM rows") && sql.includes("WHERE")) await beforeRead();
      return rows;
    },
    async transaction(operation) {
      database.exec("BEGIN IMMEDIATE");
      try {
        await operation(connection);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const storage = createSqliteReplicaRowStore({ open: async () => connection }, 1);
  const cache = new ReplicaCache(storage, { clearLegacyCache: async () => {} });
  return {
    cache,
    database,
    storage,
    reopen: () => new ReplicaCache(storage, { clearLegacyCache: async () => {} }),
    holdRead: (operation: () => Promise<void>) => {
      beforeRead = operation;
    },
  };
}

it("fills every cached workspace beneath live updates received during the SQLite read", async () => {
  const serverId = "sqlite-directory-race";
  serverIds.add(serverId);
  const { cache, database, holdRead } = createSqliteCache();
  cache.setHosts([serverId]);
  const project = normalizeProjectDescriptor({
    projectId: "project",
    projectDisplayName: "Cached",
    projectRootPath: "/repo",
    projectKind: "git",
  });
  const workspaces = ["first", "second", "third"].map((id) =>
    normalizeWorkspaceDescriptor({
      id,
      projectId: "project",
      projectDisplayName: "Cached",
      projectRootPath: "/repo",
      workspaceDirectory: `/repo/${id}`,
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: id,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    }),
  );
  cache.replaceDirectoryBaseline(serverId, {
    agents: new Map([["agent", createAgent(serverId, "agent")]]),
    workspaces: new Map(workspaces.map((workspace) => [workspace.id, workspace])),
    projects: new Map([[project.projectId, project]]),
  });
  await cache.flush();
  const client = new FakeDirectoryClient();
  const directory = new DirectorySync(
    serverId,
    {
      onAgentStoppedRunning: () => {},
      markAgentLoading: () => {},
      markAgentReady: () => {},
      markAgentError: () => {},
    },
    cache,
  );
  useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient, 1);
  directory.connectionChanged({
    client: client as unknown as DaemonClient,
    status: "online",
    source: { clientGeneration: 1, connectionEpoch: 1 },
  });
  useSessionStore.getState().updateSessionServerInfo(serverId, {
    serverId,
    hostname: null,
    version: "test",
    features: { workspaceMultiplicity: true },
  });
  directory.setAgentRouteDemand(["agent"]);
  await directory.refreshDemand();
  let updated = false;
  holdRead(async () => {
    if (updated) return;
    updated = true;
    client.emit({
      type: "workspace_update",
      payload: {
        kind: "upsert",
        workspace: {
          ...workspaces[0],
          createdAt: undefined,
          lastUserMessageAt: null,
          name: "Live",
          activityAt: null,
          statusEnteredAt: null,
        },
      },
    });
  });
  await directory.restoreCachedDirectory();
  const session = useSessionStore.getState().sessions[serverId];
  expect(
    [...session.workspaces.values()]
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  ).toEqual([
    { id: "first", name: "Live" },
    { id: "second", name: "second" },
    { id: "third", name: "third" },
  ]);
  expect(session.agents.get("agent")?.title).toBe("Cached");
  expect(session.hasWorkspaceDirectorySnapshot).toBe(true);
  directory.dispose();
  await cache.flush();
  database.close();
});

function createWorkspaceLabelDirectory(serverId: string) {
  const { client, directory } = createDirectory(serverId, { workspaceLabels: true });
  const store = useSessionStore.getState();
  store.initializeSession(serverId, client as unknown as DaemonClient, 1);
  store.updateSessionServerInfo(serverId, {
    serverId,
    hostname: null,
    version: "test",
    features: {
      directorySync: true,
      projectList: true,
      workspaceLabels: true,
      workspaceMultiplicity: true,
    },
  });
  return { client, directory };
}

async function flushWorkspaceLabels(): Promise<void> {
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
}

describe("DirectorySync workspace labels", () => {
  it("loads the catalog when an agent route is open before the sidebar", async () => {
    const serverId = "workspace-labels-route-then-full";
    const { directory } = createWorkspaceLabelDirectory(serverId);

    directory.setAgentRouteDemand(["agent-1"]);
    await directory.refreshDemand();
    directory.setDemand({}, true);
    await flushWorkspaceLabels();

    expect(useWorkspaceLabels.getState().hosts[serverId]).toMatchObject({
      status: "online",
      labels: [{ name: "Urgent", color: "red" }],
    });
    directory.dispose();
  });

  it("loads the catalog when the sidebar demands the directory first", async () => {
    const serverId = "workspace-labels-full-first";
    const { directory } = createWorkspaceLabelDirectory(serverId);

    directory.setDemand({}, true);
    await directory.refreshDemand();

    expect(useWorkspaceLabels.getState().hosts[serverId]).toMatchObject({
      status: "online",
      labels: [{ name: "Urgent", color: "red" }],
    });
    directory.dispose();
  });

  it("keeps the picker online during a full refresh", async () => {
    const serverId = "workspace-labels-refresh-no-flicker";
    const { client, directory } = createWorkspaceLabelDirectory(serverId);
    directory.setDemand({}, true);
    await directory.refreshDemand();
    const callsBeforeRefresh = client.listWorkspaceLabelsCalls;
    const statuses: string[] = [];
    const unsubscribe = useWorkspaceLabels.subscribe((state) => {
      const status = state.hosts[serverId]?.status;
      if (status) statuses.push(status);
    });

    await directory.refreshDemand();

    expect(client.listWorkspaceLabelsCalls).toBeGreaterThan(callsBeforeRefresh);
    expect(statuses).not.toContain("offline");
    unsubscribe();
    directory.dispose();
  });

  it("restores the catalog after reconnecting", async () => {
    const serverId = "workspace-labels-reconnect";
    const { client, directory } = createWorkspaceLabelDirectory(serverId);
    directory.setDemand({}, true);
    await directory.refreshDemand();

    directory.connectionChanged({
      client: null,
      status: "offline",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    expect(useWorkspaceLabels.getState().hosts[serverId]?.status).toBe("offline");
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 2 },
    });
    await flushWorkspaceLabels();

    expect(useWorkspaceLabels.getState().hosts[serverId]).toMatchObject({
      status: "online",
      labels: [{ name: "Urgent", color: "red" }],
    });
    directory.dispose();
  });
});

it.each(["before", "during", "before-metadata", "damaged"] as const)(
  "retains unchanged workspaces across route/full demand and restart (cache: %s)",
  async (timing) => {
    const cacheFirst = timing === "before";
    const damaged = timing === "damaged";
    const serverId = `cache-route-overlap-${timing}`;
    serverIds.add(serverId);
    const { cache, database, reopen, storage } = createSqliteCache();
    cache.setHosts([serverId]);
    const projectEntry: ProjectListResult["projects"][number] = {
      projectId: "P",
      projectDisplayName: "Project P",
      projectRootPath: "/repo",
      projectKind: "git",
    };
    const project = normalizeProjectDescriptor(projectEntry);
    const workspaceEntries: WorkspaceFetchResult["entries"] = ["A", "B"].map((id) => ({
      id,
      projectId: "P",
      projectDisplayName: "Project P",
      projectRootPath: "/repo",
      workspaceDirectory: `/repo/${id}`,
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: id,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    }));
    const workspaces = workspaceEntries.map(normalizeWorkspaceDescriptor);
    const cursor = { generation: "g", afterSeq: 7 };
    cache.replaceDirectoryBaseline(serverId, {
      agents: new Map(),
      projects: new Map([[project.projectId, project]]),
      workspaces: new Map(
        (damaged ? [] : workspaces).map((workspace) => [workspace.id, workspace]),
      ),
      checkpoint: { projects: cursor, workspaces: cursor, agents: cursor },
    });
    await cache.flush();
    if (damaged) {
      await storage.apply({
        deletes: [],
        upserts: [
          {
            serverId,
            kind: "checkpoint",
            id: "singleton",
            payload: JSON.stringify({ projects: cursor, workspaces: cursor, agents: cursor }),
          },
        ],
      });
    }

    // The host keeps A/B unchanged. A current cursor legitimately receives no rows.
    class UnchangedDirectoryClient extends FakeDirectoryClient {
      readonly workspaceSyncRequests: unknown[] = [];
      override async fetchWorkspaces(
        options?: Parameters<DaemonClient["fetchWorkspaces"]>[0],
      ): Promise<WorkspaceFetchResult> {
        this.fetchWorkspacesCalls += 1;
        this.lastWorkspaceOptions = options;
        this.workspaceSyncRequests.push(options?.sync);
        const changes = options?.sync?.generation === "g" && options.sync.afterSeq === 7;
        return {
          requestId: "workspaces",
          entries: changes ? [] : [workspaceEntries[options?.page?.cursor ? 1 : 0]],
          emptyProjects: [],
          pageInfo: {
            hasMore: !changes && !options?.page?.cursor,
            nextCursor: !changes && !options?.page?.cursor ? "page-2" : null,
            prevCursor: null,
          },
          sync: {
            generation: "g",
            headSeq: 7,
            mode: changes ? "changes" : "snapshot",
            removals: [],
          },
        };
      }
    }
    const client = new UnchangedDirectoryClient();
    const releaseAgents = client.holdAgentFetch();
    const releaseProjects = client.holdProjectFetch();
    const projectResult: ProjectListResult = {
      requestId: "projects",
      projects: [projectEntry],
      sync: { generation: "g", headSeq: 7, mode: "snapshot", removals: [] },
    };
    client.projectResult = projectResult;
    const callbacks = {
      onAgentStoppedRunning: () => {},
      markAgentLoading: () => {},
      markAgentReady: () => {},
      markAgentError: () => {},
    };
    const directory = new DirectorySync(serverId, callbacks, cache);
    const publishServerInfo = () => {
      useSessionStore.getState().updateSessionServerInfo(serverId, {
        serverId,
        hostname: null,
        version: "test",
        features: { workspaceMultiplicity: true, directorySync: true, projectList: true },
      });
    };
    const initializeSession = (ready = true) => {
      useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient, 1);
      if (ready) publishServerInfo();
    };
    const connection = {
      client: client as unknown as DaemonClient,
      status: "online" as const,
      source: { clientGeneration: 1, connectionEpoch: 1 },
    };
    initializeSession(timing !== "before-metadata");
    directory.connectionChanged(connection);
    const visibleIds = () =>
      [...useSessionStore.getState().sessions[serverId].workspaces.keys()].sort();
    let restarted: DirectorySync | undefined;
    const restartedCache = reopen();
    try {
      if (cacheFirst) await directory.restoreCachedDirectory();
      directory.setAgentRouteDemand(["agent"]);
      if (timing === "before-metadata") {
        await directory.restoreCachedDirectory();
        publishServerInfo();
      }
      await expect.poll(() => client.listProjectsCalls).toBe(1);
      await expect.poll(() => client.fetchAgentsCalls).toBe(1);
      directory.setDemand({}, true);
      await directory.restoreCachedDirectory();
      expect(visibleIds()).toEqual(damaged ? [] : ["A", "B"]);

      releaseProjects(projectResult);
      releaseAgents({
        requestId: "agents",
        entries: [],
        pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
        sync: {
          generation: "g",
          headSeq: 7,
          mode: cacheFirst ? "changes" : "snapshot",
          removals: [],
        },
      });
      await directory.refreshDemand();
      expect(client.lastProjectOptions).toEqual({ sync: cacheFirst ? cursor : {} });
      expect(client.workspaceSyncRequests).toEqual(cacheFirst ? [cursor] : [{}, {}]);
      expect.soft(visibleIds(), "after overlapping refresh").toEqual(["A", "B"]);
      await cache.flush();
      expect([...(await cache.readDirectory(serverId)).workspaces.keys()].sort()).toEqual([
        "A",
        "B",
      ]);

      await directory.refreshAll();
      await cache.flush();
      directory.dispose();
      useSessionStore.getState().clearSession(serverId);
      restartedCache.setHosts([serverId]);
      const persisted = await restartedCache.readDirectory(serverId);
      expect(persisted.checkpoint?.workspaces).toEqual(cursor);
      expect
        .soft([...persisted.workspaces.keys()].sort(), "persisted baseline")
        .toEqual(["A", "B"]);
      initializeSession();
      restarted = new DirectorySync(serverId, callbacks, restartedCache);
      restarted.connectionChanged(connection);
      await restarted.refreshAll();
      expect.soft(visibleIds(), "after restart and refresh").toEqual(["A", "B"]);
      const beforeUpdate = visibleIds();
      client.emit({
        type: "workspace_update",
        payload: { kind: "upsert", workspace: workspaceEntries[0], generation: "g", seq: 8 },
      });
      expect(visibleIds()).toEqual([...new Set([...beforeUpdate, "A"])].sort());
      client.emit({
        type: "workspace_update",
        payload: { kind: "upsert", workspace: workspaceEntries[1], generation: "g", seq: 9 },
      });
      expect(visibleIds()).toEqual(["A", "B"]);
    } finally {
      directory.dispose();
      restarted?.dispose();
      await cache.flush();
      await restartedCache.flush();
      database.close();
    }
  },
);

describe("agent directory pagination and stale cursor recovery", () => {
  const AGENT_QUERY = { scope: "active", sort: [{ key: "updated_at", direction: "desc" }] };

  class ScriptedAgentClient extends FakeDirectoryClient {
    readonly agentQueries: unknown[] = [];
    readonly agentResponses: AgentFetchResult[] = [];

    override async fetchAgents(options?: unknown): Promise<AgentFetchResult> {
      this.fetchAgentsCalls += 1;
      this.lastAgentOptions = options;
      this.agentQueries.push(options);
      const response = this.agentResponses.shift();
      if (!response) throw new Error("unexpected agent read");
      return response;
    }
  }

  function connectSequencedDirectory(
    serverId: string,
    client: FakeDirectoryClient,
    checkpoints?: DirectoryCheckpointStorage,
  ): DirectorySync {
    serverIds.add(serverId);
    client.pagedAgentSync = true;
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      checkpoints,
    );
    reconnect(directory, client, 1);
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { directorySync: true, workspaceMultiplicity: true, projectList: true },
    });
    return directory;
  }

  function reconnect(directory: DirectorySync, client: FakeDirectoryClient, epoch: number): void {
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: epoch },
    });
  }

  function agentPage(
    serverId: string,
    agents: Array<[id: string, title: string]>,
    nextCursor: string | null,
    sync?: AgentFetchResult["sync"],
  ): AgentFetchResult {
    return {
      requestId: "agents",
      entries: agents.map(([id, title]) => ({
        agent: { ...projectAgentSnapshot(createAgent(serverId, id)), title },
        project: deriveProjectPlacementFromCwd("/repo"),
      })),
      pageInfo: { hasMore: nextCursor !== null, nextCursor, prevCursor: null },
      ...(sync ? { sync } : {}),
    };
  }

  async function completeSequencedRead(
    directory: DirectorySync,
    client: FakeDirectoryClient,
    cursor: { generation: string; headSeq: number },
  ): Promise<void> {
    client.holdAgentFetch()({
      requestId: "agents",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      sync: { ...cursor, mode: "snapshot", removals: [] },
    });
    await directory.refreshAgents({ subscribe: {} });
  }

  it("pages a sequenced agent read and resumes a reconnect with only the changed agents", async () => {
    const serverId = "sequenced-agent-resume";
    const client = new ScriptedAgentClient();
    const directory = connectSequencedDirectory(serverId, client);
    client.agentResponses.push(
      agentPage(
        serverId,
        [
          ["agent-a", "A"],
          ["agent-b", "B"],
        ],
        "cursor-2",
        {
          generation: "g",
          headSeq: 40,
          mode: "snapshot",
          reason: "no_cursor",
          removals: [],
        },
      ),
      agentPage(serverId, [["agent-c", "C"]], null),
    );
    await directory.refreshAgents({ subscribe: {} });

    expect(client.agentQueries).toEqual([
      { ...AGENT_QUERY, subscribe: {}, page: { limit: 15 }, sync: {}, pagedSync: true },
      { ...AGENT_QUERY, page: { limit: 15, cursor: "cursor-2" } },
    ]);

    reconnect(directory, client, 2);
    client.agentResponses.push(
      agentPage(serverId, [["agent-b", "B changed"]], "cursor-2", {
        generation: "g",
        headSeq: 45,
        mode: "changes",
        removals: [{ id: "agent-c", seq: 44 }],
      }),
      agentPage(serverId, [["agent-d", "D"]], null),
    );
    await directory.refreshAgents({ subscribe: {} });

    expect(client.agentQueries.slice(2)).toEqual([
      {
        ...AGENT_QUERY,
        subscribe: {},
        page: { limit: 15 },
        sync: { generation: "g", afterSeq: 40 },
        pagedSync: true,
      },
      { ...AGENT_QUERY, page: { limit: 15, cursor: "cursor-2" } },
    ]);
    const agents = useSessionStore.getState().sessions[serverId]?.agents;
    expect(Array.from(agents?.keys() ?? []).sort()).toEqual(["agent-a", "agent-b", "agent-d"]);
    expect(agents?.get("agent-a")?.title).toBe("A");
    expect(agents?.get("agent-b")?.title).toBe("B changed");
    directory.dispose();
  });

  it("does not resume over cached agents committed after the cursor's read", async () => {
    const serverId = "review-late-cache-ghost";
    const client = new ScriptedAgentClient();
    let releaseCache!: (
      value: Awaited<ReturnType<DirectoryCheckpointStorage["readDirectory"]>>,
    ) => void;
    const cacheRead = new Promise<Awaited<ReturnType<DirectoryCheckpointStorage["readDirectory"]>>>(
      (resolve) => {
        releaseCache = resolve;
      },
    );
    const ghost = createAgent(serverId, "deleted-agent");
    const directory = connectSequencedDirectory(serverId, client, {
      readAgent: async () => undefined,
      readWorkspace: async () => undefined,
      readDirectory: () => cacheRead,
      commitDirectoryMutations: () => undefined,
    });
    const agents = () => useSessionStore.getState().sessions[serverId]?.agents;

    // An agent screen alone reads the directory without waiting for the cache.
    client.agentResponses.push(
      agentPage(serverId, [["agent-a", "A"]], null, {
        generation: "g",
        headSeq: 10,
        mode: "snapshot",
        removals: [],
      }),
    );
    directory.setAgentRouteDemand(["agent-a"]);
    await directory.refreshDemand();
    expect(Array.from(agents()?.keys() ?? [])).toEqual(["agent-a"]);

    // The sidebar asks for the directory later; the cache read lands after the completed read.
    directory.setDemand({}, true);
    releaseCache({
      agents: new Map([[ghost.id, ghost]]),
      workspaces: new Map(),
      projects: new Map(),
    });
    await expect.poll(() => agents()?.has("deleted-agent")).toBe(true);

    // A reconnect resumes from the cursor; nothing changed, so nothing removes the cached ghost.
    client.agentResponses.push(
      agentPage(serverId, [], null, {
        generation: "g",
        headSeq: 11,
        mode: "changes",
        removals: [],
      }),
    );
    reconnect(directory, client, 2);
    await directory.refreshDemand();
    expect(client.agentQueries.at(-1)).toMatchObject({ sync: { generation: "g", afterSeq: 10 } });
    expect(agents()?.has("deleted-agent")).toBe(false);
    directory.dispose();
  });

  function reloadSequencedDirectory(serverId: string, cache: ReplicaCache) {
    useSessionStore.getState().clearSession(serverId);
    cache.setHosts([serverId]);
    const client = new ScriptedAgentClient();
    return { client, directory: connectSequencedDirectory(serverId, client, cache) };
  }

  function agentEntry(serverId: string, id: string, fields: Record<string, unknown> = {}) {
    return {
      agent: { ...projectAgentSnapshot(createAgent(serverId, id)), title: id, ...fields },
      project: deriveProjectPlacementFromCwd("/repo"),
    };
  }

  it("resumes a reload from the cached agents and their saved cursor", async () => {
    const serverId = "reload-agent-resume";
    const sqlite = createSqliteCache();
    sqlite.cache.setHosts([serverId]);
    const permission = {
      id: "permission",
      provider: "codex" as const,
      name: "shell",
      kind: "tool" as const,
      title: "Run ls",
    };
    const first = new ScriptedAgentClient();
    let directory = connectSequencedDirectory(serverId, first, sqlite.cache);
    first.agentResponses.push({
      requestId: "agents",
      entries: [
        agentEntry(serverId, "agent-a", {
          pendingPermissions: [permission],
          requiresAttention: true,
          attentionReason: "permission",
          defaultModelId: "model",
        }),
        agentEntry(serverId, "agent-b"),
      ],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      sync: { generation: "g", headSeq: 40, mode: "snapshot", removals: [] },
    });
    await directory.refreshAgents({ subscribe: {} });
    const session = () => useSessionStore.getState().sessions[serverId];
    const read = session()?.agents.get("agent-a");
    expect(read?.pendingPermissions).toHaveLength(1);
    await sqlite.cache.flush();
    directory.dispose();

    // A reload with nothing changed receives no agents, and ends as the full read did.
    let cache = sqlite.reopen();
    let reload = reloadSequencedDirectory(serverId, cache);
    directory = reload.directory;
    reload.client.agentResponses.push(
      agentPage(serverId, [], null, {
        generation: "g",
        headSeq: 40,
        mode: "changes",
        removals: [],
      }),
    );
    await directory.refreshAgents({ subscribe: {} });
    expect(reload.client.agentQueries[0]).toMatchObject({
      sync: { generation: "g", afterSeq: 40 },
      pagedSync: true,
    });
    expect(session()?.agents.get("agent-a")).toEqual(read);
    expect([...(session()?.pendingPermissions.keys() ?? [])]).toEqual(["agent-a:permission"]);
    expect(session()?.hasHydratedAgents).toBe(true);
    await cache.flush();
    directory.dispose();

    // The next reload receives a new agent and a removal.
    cache = sqlite.reopen();
    reload = reloadSequencedDirectory(serverId, cache);
    directory = reload.directory;
    reload.client.agentResponses.push(
      agentPage(serverId, [["agent-c", "C"]], null, {
        generation: "g",
        headSeq: 42,
        mode: "changes",
        removals: [{ id: "agent-b", seq: 41 }],
      }),
    );
    await directory.refreshAgents({ subscribe: {} });
    expect(reload.client.agentQueries[0]).toMatchObject({
      sync: { generation: "g", afterSeq: 40 },
    });
    expect([...(session()?.agents.keys() ?? [])].sort()).toEqual(["agent-a", "agent-c"]);
    expect(session()?.agents.get("agent-a")).toEqual(read);
    directory.dispose();
  });

  it("saves a refresh's agent cursor only with the baseline that writes its rows", async () => {
    const serverId = "reload-agent-baseline-window";
    const sqlite = createSqliteCache();
    sqlite.cache.setHosts([serverId]);
    const client = new ScriptedAgentClient();
    const directory = connectSequencedDirectory(serverId, client, sqlite.cache);
    client.agentResponses.push(
      agentPage(serverId, [["agent-a", "A"]], null, {
        generation: "g",
        headSeq: 40,
        mode: "snapshot",
        removals: [],
      }),
    );
    await directory.refreshAgents({ subscribe: {} });
    await sqlite.cache.flush();
    const savedCursor = async () => {
      const cache = sqlite.reopen();
      cache.setHosts([serverId]);
      return (await cache.readDirectory(serverId)).agentResume?.cursor;
    };
    expect(await savedCursor()).toEqual({ generation: "g", afterSeq: 40 });

    // A refresh reads every agent again, but leaves their rows to the baseline after workspaces.
    reconnect(directory, client, 2);
    const releaseProjects = client.holdProjectFetch();
    client.agentResponses.push(
      agentPage(serverId, [["agent-a", "A renamed"]], null, {
        generation: "g",
        headSeq: 50,
        mode: "snapshot",
        removals: [],
      }),
    );
    const refresh = directory.refreshAll();
    await expect.poll(() => client.agentQueries.length).toBe(2);
    await expect.poll(() => client.listProjectsCalls).toBe(1);
    // A live update and the write timer land before the baseline.
    client.emit({
      type: "agent_update",
      payload: {
        kind: "upsert",
        agent: { ...projectAgentSnapshot(createAgent(serverId, "agent-b")), title: "B" },
        project: deriveProjectPlacementFromCwd("/repo"),
        generation: "g",
        seq: 51,
      },
    });
    await sqlite.cache.flush();
    expect(await savedCursor()).toEqual({ generation: "g", afterSeq: 40 });

    releaseProjects({ requestId: "projects", projects: [] });
    await refresh;
    await sqlite.cache.flush();
    expect(await savedCursor()).toEqual({ generation: "g", afterSeq: 50 });
    directory.dispose();
  });

  it("drops a rejected agent cursor from the cache so a reload reads every agent", async () => {
    const serverId = "reload-agent-rejected";
    const sqlite = createSqliteCache();
    sqlite.cache.setHosts([serverId]);
    const client = new FakeDirectoryClient();
    const directory = connectSequencedDirectory(serverId, client, sqlite.cache);
    await completeSequencedRead(directory, client, { generation: "g", headSeq: 5 });
    await sqlite.cache.flush();
    const releaseFirst = client.holdAgentFetch();
    reconnect(directory, client, 2);
    const attempt = directory.refreshAgents({ subscribe: {} });
    await expect.poll(() => client.fetchAgentsCalls).toBe(2);
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "offline",
      source: { clientGeneration: 1, connectionEpoch: 3 },
    });
    releaseFirst({
      requestId: "agents",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    await expect(attempt).rejects.toThrow();
    await sqlite.cache.flush();
    directory.dispose();

    const reload = reloadSequencedDirectory(serverId, sqlite.reopen());
    reload.client.agentResponses.push(
      agentPage(serverId, [], null, {
        generation: "g",
        headSeq: 6,
        mode: "snapshot",
        removals: [],
      }),
    );
    await reload.directory.refreshAgents({ subscribe: {} });
    expect(reload.client.agentQueries[0]).toHaveProperty("sync", {});
    reload.directory.dispose();
  });

  it("resumes from the last read, never from a later live update's sequence", async () => {
    const serverId = "sequenced-agent-live-gap";
    const client = new FakeDirectoryClient();
    const directory = connectSequencedDirectory(serverId, client);
    await completeSequencedRead(directory, client, { generation: "g", headSeq: 10 });

    // Sequence 11 changed another agent without a push to this window (another reader's read
    // sequenced it); a live update numbered past it must not move the resume point over it.
    client.emit({
      type: "agent_update",
      payload: {
        kind: "upsert",
        agent: projectAgentSnapshot(createAgent(serverId, "agent-b")),
        project: deriveProjectPlacementFromCwd("/repo"),
        generation: "g",
        seq: 12,
      },
    });
    expect(useSessionStore.getState().sessions[serverId]?.agents.has("agent-b")).toBe(true);
    reconnect(directory, client, 2);
    await directory.refreshAgents({ subscribe: {} });

    expect(client.lastAgentOptions).toMatchObject({
      sync: { generation: "g", afterSeq: 10 },
      pagedSync: true,
    });
    directory.dispose();
  });

  it("resumes workspaces from the last read, never from a later live update's sequence", async () => {
    const serverId = "sequenced-workspace-live-gap";
    const client = new FakeDirectoryClient();
    const directory = connectSequencedDirectory(serverId, client);
    const read = (headSeq: number): WorkspaceFetchResult => ({
      requestId: "workspaces",
      entries: [createWorkspaceEntry("workspace-a")],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      sync: { generation: "g", headSeq, mode: "snapshot", removals: [] },
    });
    client.holdWorkspaceFetch()(read(10));
    await directory.refreshWorkspaces({ subscribe: true });

    // Sequence 11 changed workspace-a without a push to this window (another reader's read
    // sequenced it); a live update numbered past it must not move the resume point over it.
    client.emit({
      type: "workspace_update",
      payload: {
        kind: "upsert",
        workspace: createWorkspaceEntry("workspace-b"),
        generation: "g",
        seq: 12,
      },
    });
    expect(useSessionStore.getState().sessions[serverId]?.workspaces.has("workspace-b")).toBe(true);
    reconnect(directory, client, 2);
    client.holdWorkspaceFetch()(read(12));
    await directory.refreshWorkspaces({ subscribe: true });

    expect(client.lastWorkspaceOptions).toMatchObject({ sync: { generation: "g", afterSeq: 10 } });
    directory.dispose();
  });

  it("sends today's unsequenced first page to a daemon without paged sequenced reads", async () => {
    const serverId = "cold-agent-paginated";
    serverIds.add(serverId);
    const client = new FakeDirectoryClient();
    const directory = new DirectorySync(serverId, {
      onAgentStoppedRunning: () => undefined,
      markAgentLoading: () => undefined,
      markAgentReady: () => undefined,
      markAgentError: () => undefined,
    });
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { directorySync: true, workspaceMultiplicity: true },
    });

    await directory.refreshAgents({ subscribe: {} });

    expect(client.lastAgentOptions).toEqual({
      scope: "active",
      sort: [{ key: "updated_at", direction: "desc" }],
      subscribe: {},
      page: { limit: 15 },
    });
    expect(client.lastAgentOptions).not.toHaveProperty("sync");
    directory.dispose();
  });
  it("reads a snapshot when a reconnect finds a newer daemon generation", async () => {
    const serverId = "concurrent-stale-agent-generation";
    const client = new FakeDirectoryClient();
    const writes: Array<{ checkpoint?: DirectoryCheckpoint }> = [];
    const directory = connectSequencedDirectory(serverId, client, {
      readAgent: async () => undefined,
      readWorkspace: async () => undefined,
      readDirectory: async () => ({
        agents: new Map(),
        workspaces: new Map(),
        projects: new Map(),
      }),
      commitDirectoryMutations: (_id, _mutations, checkpoint) => {
        writes.push({ checkpoint });
      },
    });
    await completeSequencedRead(directory, client, { generation: "old-gen", headSeq: 9 });
    reconnect(directory, client, 2);
    const releaseWorkspaces = client.holdWorkspaceFetch();

    const refresh = directory.refreshAll();
    await expect.poll(() => client.fetchWorkspacesCalls).toBe(1);
    // Agent fetch must wait for workspace page 1 generation before using the saved cursor.
    expect(client.fetchAgentsCalls).toBe(1);

    releaseWorkspaces({
      requestId: "workspaces",
      entries: [],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      sync: { generation: "new-gen", headSeq: 3, mode: "snapshot", removals: [] },
    });
    await refresh;

    expect(client.fetchAgentsCalls).toBe(2);
    expect(client.lastAgentOptions).toEqual({
      ...AGENT_QUERY,
      subscribe: {},
      page: { limit: 15 },
      sync: {},
      pagedSync: true,
    });
    // Agent cursors describe agents fetched in this session and never reach the cache.
    expect(writes.some((write) => write.checkpoint?.agents)).toBe(false);
    directory.dispose();
  });
  it("paginates across multiple cold pages at limit 15 without sync or duplicate subscribe", async () => {
    const serverId = "cold-multi-page";
    serverIds.add(serverId);
    const seenQueries: unknown[] = [];
    class MultiPageClient extends FakeDirectoryClient {
      override async fetchAgents(options?: unknown): Promise<AgentFetchResult> {
        this.fetchAgentsCalls += 1;
        this.lastAgentOptions = options;
        seenQueries.push(options);
        if (this.fetchAgentsCalls === 1) {
          return {
            requestId: "agents-1",
            entries: [
              {
                agent: projectAgentSnapshot(createAgent(serverId, "agent-1")),
                project: deriveProjectPlacementFromCwd("/repo"),
              },
            ],
            pageInfo: { hasMore: true, nextCursor: "cursor-2", prevCursor: null },
          };
        }
        return {
          requestId: "agents-2",
          entries: [
            {
              agent: projectAgentSnapshot(createAgent(serverId, "agent-2")),
              project: deriveProjectPlacementFromCwd("/repo"),
            },
          ],
          pageInfo: { hasMore: false, nextCursor: null, prevCursor: "cursor-2" },
        };
      }
    }
    const client = new MultiPageClient();
    const directory = new DirectorySync(serverId, {
      onAgentStoppedRunning: () => undefined,
      markAgentLoading: () => undefined,
      markAgentReady: () => undefined,
      markAgentError: () => undefined,
    });
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { directorySync: true, workspaceMultiplicity: true },
    });

    await directory.refreshAgents({ subscribe: {} });

    expect(seenQueries).toEqual([
      {
        scope: "active",
        sort: [{ key: "updated_at", direction: "desc" }],
        subscribe: {},
        page: { limit: 15 },
      },
      {
        scope: "active",
        sort: [{ key: "updated_at", direction: "desc" }],
        page: { limit: 15, cursor: "cursor-2" },
      },
    ]);
    expect(
      Array.from(useSessionStore.getState().sessions[serverId]?.agents.keys() ?? []).sort(),
    ).toEqual(["agent-1", "agent-2"]);
    directory.dispose();
  });

  it("does not blacklist a healthy agent sync cursor when an overlapping refresh supersedes it", async () => {
    const serverId = "overlapping-agent-sync";
    const client = new FakeDirectoryClient();
    const directory = connectSequencedDirectory(serverId, client);
    await completeSequencedRead(directory, client, { generation: "healthy-gen", headSeq: 5 });
    const releaseFirst = client.holdAgentFetch();

    const first = directory.refreshAgents({ subscribe: {} });
    await expect.poll(() => client.fetchAgentsCalls).toBe(2);
    const releaseSecond = client.holdAgentFetch();
    const second = directory.refreshAgents({ subscribe: {} });
    await expect.poll(() => client.fetchAgentsCalls).toBe(3);
    releaseFirst({
      requestId: "agents-stale",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    await expect(first).rejects.toThrow();
    releaseSecond({
      requestId: "agents-second",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      sync: { generation: "healthy-gen", headSeq: 6, mode: "changes", removals: [] },
    });
    await second;

    // A third refresh on the same healthy generation should still reuse the updated cursor.
    await directory.refreshAgents({ subscribe: {} });
    expect(client.lastAgentOptions).toMatchObject({
      sync: { generation: "healthy-gen", afterSeq: 6 },
    });
    directory.dispose();
  });

  it("rejects an agent sync cursor generation that disconnects in flight so reconnect reads a snapshot", async () => {
    const serverId = "failed-agent-sync-recovery";
    const client = new FakeDirectoryClient();
    const directory = connectSequencedDirectory(serverId, client);
    await completeSequencedRead(directory, client, { generation: "stale-gen", headSeq: 5 });
    const releaseFirst = client.holdAgentFetch();

    const firstAttempt = directory.refreshAgents({ subscribe: {} });
    await expect.poll(() => client.fetchAgentsCalls).toBe(2);
    expect(client.lastAgentOptions).toMatchObject({
      sync: { generation: "stale-gen", afterSeq: 5 },
      pagedSync: true,
    });

    // Simulate the socket dropping while waiting on the sequenced read.
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "offline",
      source: { clientGeneration: 1, connectionEpoch: 2 },
    });
    releaseFirst({
      requestId: "agents",
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
    await expect(firstAttempt).rejects.toThrow();

    // Reconnect: the rejected generation must not be sent again; read a snapshot instead.
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 3 },
    });
    await directory.refreshAgents({ subscribe: {} });

    expect(client.lastAgentOptions).toEqual({
      ...AGENT_QUERY,
      subscribe: {},
      page: { limit: 15 },
      sync: {},
      pagedSync: true,
    });
    directory.dispose();
  });

  it("paints each agent page as it arrives and removes missing agents after the last page", async () => {
    const serverId = "progressive-agent-pages";
    serverIds.add(serverId);
    const pages: Array<(result: AgentFetchResult) => void> = [];
    class PagedClient extends FakeDirectoryClient {
      override fetchAgents(options?: unknown): Promise<AgentFetchResult> {
        this.fetchAgentsCalls += 1;
        this.lastAgentOptions = options;
        return new Promise((resolve) => pages.push(resolve));
      }
    }
    const client = new PagedClient();
    const page = (ids: string[], nextCursor: string | null): AgentFetchResult => ({
      requestId: "agents",
      entries: ids.map((id) => ({
        agent: projectAgentSnapshot(createAgent(serverId, id)),
        project: deriveProjectPlacementFromCwd("/repo"),
      })),
      pageInfo: { hasMore: nextCursor !== null, nextCursor, prevCursor: null },
    });
    const agentRows: DirectoryReplicaMutation[] = [];
    const baselines: string[][] = [];
    const cachedAgent = createAgent(serverId, "removed-agent");
    const directory = new DirectorySync(
      serverId,
      {
        onAgentStoppedRunning: () => undefined,
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      {
        readAgent: async () => undefined,
        readWorkspace: async () => undefined,
        readDirectory: async () => ({
          agents: new Map([[cachedAgent.id, cachedAgent]]),
          workspaces: new Map(),
          projects: new Map(),
        }),
        commitDirectoryMutations: (_serverId, mutations) =>
          agentRows.push(...mutations.filter((mutation) => mutation.kind === "agent")),
        replaceDirectoryBaseline: (_serverId, cached) =>
          baselines.push(Array.from(cached.agents.keys()).sort()),
      },
    );
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });
    const session = () => useSessionStore.getState().sessions[serverId];

    const refresh = directory.refreshAll();
    await expect.poll(() => pages.length).toBe(1);
    expect(session()?.agents.has("removed-agent")).toBe(true);
    expect(session()?.hasHydratedAgents).toBe(false);

    pages[0]?.(page(["agent-1"], "cursor-2"));
    await expect.poll(() => pages.length).toBe(2);
    expect(session()?.agents.has("agent-1")).toBe(true);
    expect(session()?.agents.has("removed-agent")).toBe(true);
    // Folding may use this painted directory; tab reconciliation still waits for hydration.
    expect(session()?.hasAgentDirectorySnapshot).toBe(true);
    expect(session()?.hasHydratedAgents).toBe(false);

    pages[1]?.(page(["agent-2"], null));
    await refresh;
    expect(Array.from(session()?.agents.keys() ?? []).sort()).toEqual(["agent-1", "agent-2"]);
    expect(session()?.hasHydratedAgents).toBe(true);
    expect(agentRows).toEqual([]);
    expect(baselines).toEqual([["agent-1", "agent-2"]]);
    directory.dispose();
  });

  it("keeps a live agent update that is newer than a later page", async () => {
    const serverId = "progressive-agent-live-update";
    serverIds.add(serverId);
    const pages: Array<(result: AgentFetchResult) => void> = [];
    class PagedClient extends FakeDirectoryClient {
      override fetchAgents(options?: unknown): Promise<AgentFetchResult> {
        this.fetchAgentsCalls += 1;
        this.lastAgentOptions = options;
        return new Promise((resolve) => pages.push(resolve));
      }
    }
    const client = new PagedClient();
    const snapshot = (id: string, title: string, updatedAt: string) => ({
      ...projectAgentSnapshot(createAgent(serverId, id)),
      title,
      updatedAt,
    });
    const page = (
      agents: ReturnType<typeof snapshot>[],
      nextCursor: string | null,
    ): AgentFetchResult => ({
      requestId: "agents",
      entries: agents.map((agent) => ({ agent, project: deriveProjectPlacementFromCwd("/repo") })),
      pageInfo: { hasMore: nextCursor !== null, nextCursor, prevCursor: null },
    });
    const directory = new DirectorySync(serverId, {
      onAgentStoppedRunning: () => undefined,
      markAgentLoading: () => undefined,
      markAgentReady: () => undefined,
      markAgentError: () => undefined,
    });
    directory.connectionChanged({
      client: client as unknown as DaemonClient,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 1 },
    });
    const store = useSessionStore.getState();
    store.initializeSession(serverId, client as unknown as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: "test",
      features: { workspaceMultiplicity: true },
    });
    const title = (id: string) =>
      useSessionStore.getState().sessions[serverId]?.agents.get(id)?.title;

    const refresh = directory.refreshAgents({ subscribe: {} });
    await expect.poll(() => pages.length).toBe(1);
    pages[0]?.(page([snapshot("agent-1", "Page", "2026-08-26T00:00:01.000Z")], "cursor-2"));
    await expect.poll(() => pages.length).toBe(2);
    client.emit({
      type: "agent_update",
      payload: {
        kind: "upsert",
        agent: snapshot("agent-2", "Live", "2026-08-26T00:00:03.000Z"),
        project: deriveProjectPlacementFromCwd("/repo"),
      },
    });
    pages[1]?.(page([snapshot("agent-2", "Page", "2026-08-26T00:00:02.000Z")], "cursor-3"));
    await expect.poll(() => pages.length).toBe(3);
    expect(title("agent-2")).toBe("Live");

    pages[2]?.(page([snapshot("agent-3", "Page", "2026-08-26T00:00:01.000Z")], null));
    await refresh;
    expect(title("agent-2")).toBe("Live");
    expect(title("agent-3")).toBe("Page");
    directory.dispose();
  });
});
