import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export type LabInstallerConflict =
  | { kind: "running"; pid: number }
  | { kind: "stopped"; pid: number }
  | { kind: "starting" }
  | { kind: "dev" }
  | { kind: "upgrade"; release: string | null }
  | { kind: "follow" }
  | { kind: "unreadable" };

const LockOwner = z.object({
  pid: z.number().int().min(2),
  kind: z.string().optional(),
});

const UpgradeJournal = z.object({
  completedAt: z.string().min(1).optional(),
  plan: z
    .object({
      to: z
        .object({
          release: z.string().nullable().optional(),
          version: z.string().nullable().optional(),
        })
        .optional(),
    })
    .optional(),
});

async function readIfPresent(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function lockConflict(contents: string): LabInstallerConflict {
  if (!contents.trim()) return { kind: "starting" };
  const owner = LockOwner.safeParse(JSON.parse(contents));
  if (!owner.success) return { kind: "starting" };
  const { pid, kind } = owner.data;
  if (!processAlive(pid)) return { kind: "stopped", pid };
  return kind === "dev-environment" ? { kind: "dev" } : { kind: "running", pid };
}

/** The installer publishes its lock before checking the active Lab journal. */
export async function readLabInstallerConflict(
  installRoot: string | undefined,
): Promise<LabInstallerConflict | null> {
  if (!installRoot) return null;
  const state = path.join(installRoot, "state");
  try {
    const lock = await readIfPresent(path.join(state, "upgrade.lock"));
    if (lock !== null) return lockConflict(lock);
    const upgrade = await readIfPresent(path.join(state, "upgrade.json"));
    if (upgrade !== null) {
      const journal = UpgradeJournal.parse(JSON.parse(upgrade));
      if (!journal.completedAt)
        return {
          kind: "upgrade",
          release: journal.plan?.to?.release ?? journal.plan?.to?.version ?? null,
        };
    }
    const follow = await readIfPresent(path.join(state, "coordinator-follow.json"));
    if (follow !== null && !UpgradeJournal.parse(JSON.parse(follow)).completedAt)
      return { kind: "follow" };
    return null;
  } catch {
    return { kind: "unreadable" };
  }
}

const InstallHistory = z.object({
  outputs: z
    .object({
      upgrades: z
        .array(
          z.object({
            endedLab: z.string().uuid().optional(),
            completedAt: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});

/** Read installer-owned receipts without rewriting the coordinator's Lab journal. */
export async function readCompletedLabRecoveries(
  installRoot: string | undefined,
): Promise<ReadonlySet<string>> {
  if (!installRoot) return new Set();
  try {
    const text = await readIfPresent(path.join(installRoot, "state", "install.json"));
    if (!text) return new Set();
    const upgrades = InstallHistory.parse(JSON.parse(text)).outputs?.upgrades ?? [];
    return new Set(
      upgrades.flatMap(({ endedLab, completedAt }) => (endedLab && completedAt ? [endedLab] : [])),
    );
  } catch {
    return new Set();
  }
}

export function describeLabInstallerConflict(
  conflict: LabInstallerConflict,
  selection?: { host: string; coordinator: string; restore: string | null; hostRestarted: boolean },
): string {
  const split = selection
    ? `This Lab update stopped before switching the coordinator. The Host ${selection.hostRestarted ? "runs" : "selects"} ${selection.host}, and the coordinator runs ${selection.coordinator}.`
    : "Nothing was changed.";
  const retry = "Request the Lab update again when it finishes.";
  const rerun = selection
    ? "Rerun the installer to put both on one release."
    : "Rerun the installer to finish its upgrade, then request the Lab update again.";
  switch (conflict.kind) {
    case "running":
    case "starting": {
      const reason =
        conflict.kind === "running"
          ? `The installer is upgrading this installation (process ${conflict.pid}).`
          : "The installer is starting.";
      const recovery = selection
        ? "When the installer finishes, both run its release. If it stops first, rerun it."
        : retry;
      return `${reason} ${split} ${recovery}`;
    }
    case "stopped": {
      const owner = selection ? "" : ` (process ${conflict.pid} has ended)`;
      return `A stopped installer left its lock${owner}. ${split} ${rerun}`;
    }
    case "dev": {
      const recovery = selection?.restore
        ? `Request a rollback to put the Host back on ${selection.restore}, or the Lab update again when it finishes.`
        : retry;
      return `A Dev environment change is running. ${split} ${recovery}`;
    }
    case "upgrade": {
      const target = conflict.release ? ` to ${conflict.release}` : "";
      return `An installer upgrade${target} stopped part way. ${split} ${rerun}`;
    }
    case "follow":
      return `A coordinator follow stopped part way. ${split} ${rerun}`;
    case "unreadable":
      return `The installer update state could not be verified. ${split} ${rerun}`;
  }
}
