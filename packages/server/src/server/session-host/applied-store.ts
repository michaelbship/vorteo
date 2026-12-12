import { randomUUID } from "node:crypto";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { preparePrivateDirectory, type SessionHostPaths } from "./host-files.js";

const FILE_MODE = 0o600;

const AppliedRecordSchema = z
  .object({
    /** The host run whose seqs these are; another host's seqs mean nothing. */
    hostId: z.string().min(1).max(200),
    lastAppliedSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  })
  .strict();
export type AppliedRecord = z.infer<typeof AppliedRecordSchema>;

// Kept apart from the applied record, whose strict schema an older worker must still read after
// a rollback.
const OwnerRecordSchema = z
  .object({
    /** The host run that was asked to open the session; another host's sessions are gone. */
    hostId: z.string().min(1).max(200),
    /**
     * Registered provider ids, which name accounts, that may have opened this agent's session on
     * that host. One entry once an open succeeds; more while an earlier open is unresolved.
     */
    accounts: z.array(z.string().min(1).max(200)).min(1).max(256),
  })
  .strict();
export type HostedOwnerRecord = z.infer<typeof OwnerRecordSchema>;

/**
 * For each hosted agent, the last event this worker applied. A later worker rebuilds the timeline
 * from events up to it and applies only later events live, so nothing is shown twice. Each record
 * is written before the host is told the events were applied.
 *
 * Beside it, the accounts each hosted session may have been opened for. The host runs a session
 * with the settings it was opened with for as long as it lives, but knows sessions only by agent
 * id. An account is added before the host is asked to open, and the list narrows to it once the
 * open succeeds, so a worker that dies before it saves the agent's record still leaves enough
 * behind to refuse driving the session under another account. An account is removed only once
 * its session is known to be gone.
 */
export interface AppliedSeqStore {
  write(agentId: string, record: AppliedRecord): Promise<void>;
  read(agentId: string): Promise<AppliedRecord | null>;
  remove(agentId: string): Promise<void>;
  list(): Promise<Map<string, AppliedRecord>>;
  readOwner(agentId: string): Promise<HostedOwnerRecord | null>;
  /** Adds an account about to open on this host; a record for another host is replaced. */
  addOwner(agentId: string, hostId: string, account: string): Promise<void>;
  /** The host opened the session for this account, so no other account owns it. */
  confirmOwner(agentId: string, hostId: string, account: string): Promise<void>;
  /** Without `accounts`, removes the record; with them, removes those accounts on that host. */
  removeOwner(
    agentId: string,
    only?: { hostId: string; accounts: readonly string[] },
  ): Promise<void>;
  listOwners(): Promise<Map<string, HostedOwnerRecord>>;
}

/** Agent ids become file names, so they are encoded rather than trusted as paths. */
function fileName(agentId: string): string {
  return `${Buffer.from(agentId, "utf8").toString("base64url")}.json`;
}

function agentIdFromFile(file: string): string | null {
  if (!file.endsWith(".json") || file.startsWith(".")) return null;
  return Buffer.from(file.slice(0, -".json".length), "base64url").toString("utf8");
}

/** One private folder of per-agent records, each written atomically and in order per agent. */
function createRecordFolder<T>(
  paths: SessionHostPaths,
  folder: string,
  schema: z.ZodType<T>,
  prepareParent: () => Promise<void>,
) {
  const directory = path.join(paths.directory, folder);
  /** Writes for one agent run in order, so an older record never replaces a newer one. */
  const queues = new Map<string, Promise<void>>();
  let prepared: Promise<void> | null = null;

  function prepare(): Promise<void> {
    prepared ??= prepareParent()
      .then(() => preparePrivateDirectory(directory))
      .catch((error: unknown) => {
        prepared = null;
        throw error;
      });
    return prepared;
  }

  function enqueue(agentId: string, task: () => Promise<void>): Promise<void> {
    const next = (queues.get(agentId) ?? Promise.resolve()).catch(() => {}).then(task);
    queues.set(agentId, next);
    return next.finally(() => {
      if (queues.get(agentId) === next) queues.delete(agentId);
    });
  }

  async function read(agentId: string): Promise<T | null> {
    let raw: string;
    try {
      raw = await readFile(path.join(directory, fileName(agentId)), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    try {
      const parsed = schema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async function store(agentId: string, record: T | null): Promise<void> {
    const target = path.join(directory, fileName(agentId));
    if (record === null) {
      await rm(target, { force: true });
      return;
    }
    await prepare();
    const temporary = path.join(directory, `.${process.pid}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify(schema.parse(record)), {
        mode: FILE_MODE,
        flag: "wx",
      });
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  return {
    write: (agentId: string, record: T) => enqueue(agentId, () => store(agentId, record)),
    read,
    remove: (agentId: string) => enqueue(agentId, () => store(agentId, null)),
    /** Reads and replaces one record in its agent's order; null removes it. */
    update: (agentId: string, change: (current: T | null) => T | null) =>
      enqueue(agentId, async () => store(agentId, change(await read(agentId)))),
    async list() {
      const records = new Map<string, T>();
      let files: string[];
      try {
        files = await readdir(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return records;
        throw error;
      }
      for (const file of files) {
        const agentId = agentIdFromFile(file);
        if (!agentId) continue;
        const record = await read(agentId);
        if (record) records.set(agentId, record);
      }
      return records;
    },
  };
}

export function createAppliedSeqStore(paths: SessionHostPaths): AppliedSeqStore {
  let parent: Promise<void> | null = null;
  const prepareParent = () =>
    (parent ??= preparePrivateDirectory(paths.directory).catch((error: unknown) => {
      parent = null;
      throw error;
    }));
  const applied = createRecordFolder(paths, "applied", AppliedRecordSchema, prepareParent);
  const owners = createRecordFolder(paths, "owners", OwnerRecordSchema, prepareParent);
  return {
    write: applied.write,
    read: applied.read,
    remove: (agentId) => applied.remove(agentId),
    list: applied.list,
    readOwner: owners.read,
    addOwner: (agentId, hostId, account) =>
      owners.update(agentId, (current) =>
        current?.hostId === hostId
          ? { hostId, accounts: [...new Set([...current.accounts, account])] }
          : { hostId, accounts: [account] },
      ),
    confirmOwner: (agentId, hostId, account) =>
      owners.write(agentId, { hostId, accounts: [account] }),
    removeOwner: (agentId, only) =>
      only
        ? owners.update(agentId, (current) => {
            if (current?.hostId !== only.hostId) return current;
            const accounts = current.accounts.filter((account) => !only.accounts.includes(account));
            return accounts.length > 0 ? { hostId: current.hostId, accounts } : null;
          })
        : owners.remove(agentId),
    listOwners: owners.list,
  };
}
