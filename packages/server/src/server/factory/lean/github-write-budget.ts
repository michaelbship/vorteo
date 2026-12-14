import { lstat, mkdtemp, open, realpath, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { readPrivateBootstrapConfiguration } from "../../execution-installation/coordinator-bootstrap-private-configuration.js";
import { writePrivateFileAtomic } from "../../private-files.js";
import type { ProjectState } from "../project/state.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MINUTE_LIMIT = 80;
const HOUR_LIMIT = 500;
// Samples are rounded down to whole milliseconds.
const CLOCK_GRACE = 1;
const HISTORY_FILE = "reservations.json";
const MAX_HISTORY_BYTES = 1024 * 1024;
const LOCK_WAIT_MS = 1_500;

export class GitHubWriteBudgetExceeded extends Error {
  constructor() {
    super("Factory reached its GitHub write budget.");
  }
}

export type GitHubWriteCharge = (viewer: number, machineCount: number) => void | Promise<void>;

const timestamp = z.number().int().nonnegative();
const history = z
  .strictObject({
    version: z.literal(1),
    elapsed: timestamp,
    monotonicMs: timestamp,
    viewers: z.record(z.string().regex(/^[1-9][0-9]*$/u), z.array(timestamp).max(HOUR_LIMIT)),
  })
  .refine((state) =>
    Object.values(state.viewers).every((list) => list.every((t) => t <= state.elapsed)),
  );
type History = z.infer<typeof history>;
const pendingByDirectory = new Map<string, Promise<void>>();

interface BudgetLockDatabase {
  exec(sql: string): void;
  close(): void;
}

interface RegisteredProject {
  projectId: string;
  repository: string;
}

/** Read every registered Lean policy, even when its local project is paused. */
export async function readGitHubWriteMachineCount(
  localServerId: string,
  known: Record<string, Pick<ProjectState, "mode" | "repository">>,
  readInstallations: (project: RegisteredProject) => Promise<readonly string[] | null>,
): Promise<number> {
  const repositories = new Map<string, RegisteredProject>();
  for (const [projectId, project] of Object.entries(known)) {
    if (project.mode === "lean") {
      repositories.set(project.repository.toLowerCase(), {
        projectId,
        repository: project.repository,
      });
    }
  }
  // An empty registry can also mean the project state file is missing.
  if (repositories.size === 0) return 0;
  const machines = new Set([localServerId]);
  await Promise.all(
    Array.from(repositories.values(), async (project) => {
      const installations = await readInstallations(project);
      if (!installations) {
        throw new Error(
          "A registered Lean Factory project is missing its GitHub write budget policy.",
        );
      }
      for (const installation of installations) machines.add(installation.split("/")[0]);
    }),
  );
  return machines.size;
}

/** One rolling allowance per GitHub viewer, shared by the local daemon's write transports. */
export function createGitHubWriteBudget(now = () => performance.now()): GitHubWriteCharge {
  const accounts = new Map<number, number[]>();

  return (viewer, machineCount) => {
    requireMachineCount(machineCount);
    const at = now();
    const recent = (accounts.get(viewer) ?? []).filter((write) => write > at - HOUR);
    requireCapacity(recent, machineCount, at - MINUTE);
    recent.push(at);
    accounts.set(viewer, recent);
  };
}

/** Serialize reservations even when a previous daemon worker is still exiting. */
export function createDurableGitHubWriteBudget(
  home: string,
  readMonotonicMs = () => Number(process.hrtime.bigint() / 1_000_000n),
): GitHubWriteCharge {
  return async (viewer, machineCount) => {
    requireMachineCount(machineCount);
    requireCapacity([], machineCount, 0);
    if (!Number.isSafeInteger(viewer) || viewer < 1)
      throw new Error("Factory could not verify the authenticated GitHub viewer.");

    const canonicalHome = await realpath(home).catch((error: unknown) => {
      throw new Error("Factory could not locate its GitHub write budget history.", {
        cause: error,
      });
    });
    const directory = join(canonicalHome, "github-write-budget");
    const operation = (pendingByDirectory.get(directory) ?? Promise.resolve()).then(() =>
      withBudgetLock(canonicalHome, async () => {
        const clock = timestamp.parse(readMonotonicMs());
        const previous = await readHistory(directory, clock);
        const state: History = previous ?? {
          version: 1,
          elapsed: 0,
          monotonicMs: clock,
          viewers: {},
        };
        const key = String(viewer);
        for (const [account, writes] of Object.entries(state.viewers)) {
          const recent = writes.filter((write) => write > state.elapsed - HOUR - CLOCK_GRACE);
          if (recent.length) state.viewers[account] = recent;
          else delete state.viewers[account];
        }
        const recent = state.viewers[key] ?? [];
        requireCapacity(recent, machineCount, state.elapsed - MINUTE - CLOCK_GRACE);
        state.viewers[key] = [...recent, state.elapsed];
        return previous
          ? saveHistory(join(directory, HISTORY_FILE), state)
          : publishHistory(canonicalHome, directory, state);
      }),
    );
    const tail = operation.then(
      () => undefined,
      () => undefined,
    );
    pendingByDirectory.set(directory, tail);
    try {
      await operation;
    } finally {
      if (pendingByDirectory.get(directory) === tail) pendingByDirectory.delete(directory);
    }
  };
}

async function withBudgetLock(home: string, charge: () => Promise<void>) {
  const file = join(home, ".github-write-budget-lock.sqlite");
  let database: BudgetLockDatabase | undefined;
  try {
    try {
      const handle = await open(file, "wx", 0o600);
      await handle.close();
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
    const before = await budgetLockIdentity(file);
    // The runtime ships SQLite, but the repository's Node 20 typings predate this builtin.
    const specifier: string = "node:sqlite";
    const { DatabaseSync }: { DatabaseSync: new (file: string) => BudgetLockDatabase } =
      await import(specifier);
    const lock = (database = new DatabaseSync(file));
    // This database is only a lock inode. SQLite releases its OS lock on close or process death.
    lock.exec("PRAGMA busy_timeout = 0");
    const deadline = performance.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        lock.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        const busy = error instanceof Error && "errcode" in error && error.errcode === 5;
        if (!busy || performance.now() >= deadline) throw error;
        await delay(25);
      }
    }
    if ((await budgetLockIdentity(file)) !== before)
      throw new Error("The budget lock file changed while acquiring the lock.");
  } catch (error) {
    database?.close();
    throw new Error("Factory could not acquire its GitHub write budget lock.", { cause: error });
  }
  try {
    await charge();
  } finally {
    database.close();
  }
}

async function budgetLockIdentity(file: string) {
  const entry = await lstat(file, { bigint: true });
  const uid = process.getuid?.();
  const privateOwner = uid === undefined || (entry.uid === BigInt(uid) && !(entry.mode & 0o077n));
  if (!entry.isFile() || entry.nlink !== 1n || entry.size !== 0n || !privateOwner)
    throw new Error("The budget lock requires a private, regular file.");
  return `${entry.dev}:${entry.ino}`;
}

function requireMachineCount(machineCount: number) {
  if (!Number.isSafeInteger(machineCount) || machineCount < 1)
    throw new Error("Factory could not determine the GitHub write budget machine roster.");
}

function requireCapacity(recent: number[], machineCount: number, minuteCutoff: number) {
  const minuteWrites = recent.filter((write) => write > minuteCutoff).length;
  if (
    recent.length >= Math.floor(HOUR_LIMIT / machineCount) ||
    minuteWrites >= Math.floor(MINUTE_LIMIT / machineCount)
  )
    throw new GitHubWriteBudgetExceeded();
}

async function readHistory(directory: string, monotonicMs: number): Promise<History | null> {
  try {
    const entry = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!entry) return null;
    if (!entry.isDirectory() || (await realpath(directory)) !== directory)
      throw new Error("The budget directory is not a native state directory.");
    const file = join(directory, HISTORY_FILE);
    const uid = process.getuid?.();
    const value =
      uid === undefined
        ? await readHistoryWithoutPosixPermissions(file)
        : readPrivateBootstrapConfiguration(file, uid);
    const state = history.parse(value);
    // The Host monotonic clock spans daemon restarts and ignores wall clock jumps. After a reboot
    // it can undercount elapsed time. Rebase a lower sample without aging out any reservations.
    if (monotonicMs < state.monotonicMs) {
      state.monotonicMs = monotonicMs;
      await saveHistory(file, state);
    } else {
      state.elapsed = timestamp.parse(state.elapsed + monotonicMs - state.monotonicMs);
      state.monotonicMs = monotonicMs;
    }
    return state;
  } catch (error) {
    throw new Error("Factory could not read its GitHub write budget history.", { cause: error });
  }
}

// Windows uses the daemon home's inherited ACL. The state must still be a regular owned-path file.
async function readHistoryWithoutPosixPermissions(file: string): Promise<unknown> {
  const listed = await lstat(file);
  if (!listed.isFile() || (await realpath(file)) !== file)
    throw new Error("The budget file is not in the native state directory.");
  const handle = await open(file, "r");
  try {
    const opened = await handle.stat();
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      opened.ino !== listed.ino ||
      opened.dev !== listed.dev ||
      opened.size > MAX_HISTORY_BYTES
    )
      throw new Error("The budget file changed or is unreadable.");
    return JSON.parse(await handle.readFile("utf8"));
  } finally {
    await handle.close();
  }
}

async function publishHistory(home: string, directory: string, state: History) {
  const temporary = await mkdtemp(join(home, ".github-write-budget-"));
  try {
    await saveHistory(join(temporary, HISTORY_FILE), state);
    // Establish the directory and its first reservation together, so a failed write can be retried.
    await rename(temporary, directory);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function saveHistory(file: string, state: History) {
  try {
    const data = JSON.stringify(state);
    if (Buffer.byteLength(data) > MAX_HISTORY_BYTES)
      throw new Error("The budget history exceeds the private state file size limit.");
    await writePrivateFileAtomic(file, data);
  } catch (error) {
    throw new Error("Factory could not save its GitHub write budget history.", { cause: error });
  }
}
