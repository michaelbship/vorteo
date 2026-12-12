import type { AgentSnapshotPayload } from "../messages.js";
import type { WorkspaceRegistry } from "../workspace-registry.js";
import type { AgentManager, ManagedAgent } from "./agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "./agent-storage.js";

interface AgentDirectoryFilter {
  labels?: Record<string, string>;
  includeArchived?: boolean;
  includeBackground?: boolean;
  includeUnavailablePersisted?: boolean;
}

/** Live agents and durable records an agent listing chooses from. */
interface AgentDirectorySources {
  live: ManagedAgent[];
  stored: StoredAgentRecord[];
}

/** Public agent discovery owns workspace visibility for live and durable records. */
export class AgentDirectory {
  constructor(
    private readonly deps: {
      manager: Pick<AgentManager, "listAgents">;
      storage: Pick<AgentStorage, "list">;
      workspaces: Pick<WorkspaceRegistry, "get" | "list">;
      projectLive(agent: ManagedAgent): Promise<AgentSnapshotPayload>;
      projectStored(record: StoredAgentRecord): AgentSnapshotPayload;
      isProviderVisible(provider: string): boolean;
      isStoredProviderAvailable(record: StoredAgentRecord): boolean;
    },
  ) {}

  /** Human prompt recency includes archived/unavailable agents without projecting their UI payloads. */
  async workspaceLastUserMessageTimes(): Promise<Map<string, string>> {
    const live = this.deps.manager.listAgents();
    const liveIds = new Set(live.map((agent) => agent.id));
    const times = new Map<string, string>();
    const record = (workspaceId: string | undefined, at: string | null | undefined) => {
      if (!workspaceId || !at) return;
      const previous = times.get(workspaceId);
      if (!previous || at > previous) times.set(workspaceId, at);
    };
    for (const agent of await this.deps.storage.list()) {
      if (!agent.internal && !liveIds.has(agent.id))
        record(agent.workspaceId, agent.lastUserMessageAt);
    }
    for (const agent of live) {
      if (!agent.internal) record(agent.workspaceId, agent.lastUserMessageAt?.toISOString());
    }
    return times;
  }

  async includes(
    agent: Pick<AgentSnapshotPayload, "workspaceId" | "internal">,
    includeBackground = false,
  ): Promise<boolean> {
    if (agent.internal) return false;
    if (includeBackground || !agent.workspaceId) return true;
    return !(await this.deps.workspaces.get(agent.workspaceId))?.background;
  }

  async list(filter?: AgentDirectoryFilter): Promise<AgentSnapshotPayload[]> {
    return this.listAmong(
      { live: this.deps.manager.listAgents(), stored: await this.deps.storage.list() },
      filter,
    );
  }

  /**
   * What `list` lists among only these agents, so a caller that looks agents up by id projects
   * just those. A record whose agent is live is listed as the live agent.
   */
  async listAmong(
    agents: AgentDirectorySources,
    filter?: AgentDirectoryFilter,
  ): Promise<AgentSnapshotPayload[]> {
    const live = agents.live.filter((agent) => !agent.internal);
    const liveIds = new Set(live.map((agent) => agent.id));
    const labels = Object.entries(filter?.labels ?? {});
    const backgroundIds = new Set(
      filter?.includeBackground
        ? []
        : (await this.deps.workspaces.list())
            .filter((workspace) => workspace.background)
            .map((workspace) => workspace.workspaceId),
    );
    const matches = (agent: {
      archivedAt?: string | null;
      workspaceId?: string;
      labels?: Record<string, string>;
    }) =>
      (filter?.includeArchived || !agent.archivedAt) &&
      (filter?.includeBackground || !agent.workspaceId || !backgroundIds.has(agent.workspaceId)) &&
      labels.every(([key, value]) => agent.labels?.[key] === value);
    const stored = agents.stored
      .filter((record) => !record.internal && !liveIds.has(record.id) && matches(record))
      .filter(
        (record) =>
          filter?.includeUnavailablePersisted || this.deps.isStoredProviderAvailable(record),
      )
      .map((record) => this.deps.projectStored(record));
    const active = await Promise.all(
      live.filter(matches).map((agent) => this.deps.projectLive(agent)),
    );
    return [...active, ...stored]
      .filter(matches)
      .filter((agent) => this.deps.isProviderVisible(agent.provider));
  }
}

/**
 * Keeps the rest of one paged directory read, keyed by the cursor its last page issued: the
 * order the first page sorted, as agent ids, so later pages project only their own agents
 * instead of projecting and sorting the whole directory again. Reads expire on a timer, and the
 * oldest are dropped once more than `maxReads` reads or `maxEntries` entries in all are kept
 * (the newest read always stays), so abandoned reads do not leak; `clear` releases them all
 * when the session ends.
 */
export class AgentDirectoryPages<T> {
  private readonly reads = new Map<string, { entries: T[]; expiresAt: number }>();
  private keptEntries = 0;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: { ttlMs: number; maxReads: number; maxEntries: number }) {}

  take(key: string): T[] | null {
    this.prune();
    const read = this.reads.get(key);
    if (!read) return null;
    this.drop(key);
    this.scheduleExpiry();
    return read.entries;
  }

  keep(key: string, entries: T[]): void {
    this.prune();
    this.drop(key);
    this.reads.set(key, { entries, expiresAt: Date.now() + this.options.ttlMs });
    this.keptEntries += entries.length;
    for (const oldest of this.reads.keys()) {
      if (oldest === key) break;
      if (this.reads.size <= this.options.maxReads && this.keptEntries <= this.options.maxEntries)
        break;
      this.drop(oldest);
    }
    this.scheduleExpiry();
  }

  clear(): void {
    this.reads.clear();
    this.keptEntries = 0;
    this.scheduleExpiry();
  }

  private drop(key: string): void {
    const read = this.reads.get(key);
    if (!read) return;
    this.reads.delete(key);
    this.keptEntries -= read.entries.length;
  }

  private prune(): void {
    const now = Date.now();
    for (const [key, read] of this.reads) {
      if (read.expiresAt <= now) this.drop(key);
    }
  }

  // One unref'd timer for the next expiry, so kept reads never hold the daemon open.
  private scheduleExpiry(): void {
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    let next = Infinity;
    for (const read of this.reads.values()) next = Math.min(next, read.expiresAt);
    if (next === Infinity) return;
    this.expiryTimer = setTimeout(
      () => {
        this.expiryTimer = null;
        this.prune();
        this.scheduleExpiry();
      },
      Math.max(0, next - Date.now()),
    );
    this.expiryTimer.unref?.();
  }
}
