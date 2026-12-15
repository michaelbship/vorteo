import { promises as fs } from "node:fs";
import type { Logger } from "pino";
import { z } from "zod";

import { writeJsonFileAtomic } from "../atomic-file.js";

export const SystemStateSchema = z
  .object({
    optimizer: z
      .object({
        agentId: z.string().min(1),
        createdAt: z.string(),
        scheduleId: z.string().min(1).optional(),
      })
      .optional(),
    builds: z
      .object({
        agentId: z.string().min(1),
        createdAt: z.string(),
      })
      .optional(),
  })
  .passthrough();

export type SystemState = z.infer<typeof SystemStateSchema>;

// Serialize read-modify-write updates to the same state.json file so concurrent
// system-agent bootstraps (Mechanic and Builds) never clobber each other's records.
const stateLocks = new Map<string, Promise<void>>();

async function withStateLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const previous = stateLocks.get(filePath) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  stateLocks.set(filePath, chained);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (stateLocks.get(filePath) === chained) stateLocks.delete(filePath);
  }
}

/** The recorded state, `{}` when there is none, or null when the file is damaged. */
export async function readSystemState(
  filePath: string,
  logger: Pick<Logger, "warn">,
  subject: string,
): Promise<SystemState | null> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  let parsed: ReturnType<typeof SystemStateSchema.safeParse>;
  try {
    parsed = SystemStateSchema.safeParse(JSON.parse(raw));
  } catch {
    parsed = SystemStateSchema.safeParse(null);
  }
  if (parsed.success) return parsed.data;
  // Overwriting it could forget an agent the daemon already created, so stop instead.
  logger.warn({ filePath }, `Vorteo System state is damaged; ${subject} is not created`);
  return null;
}

/**
 * Serialized atomic read-modify-write for `$PASEO_HOME/system/state.json`.
 * Returns the written state, or null if the existing file is damaged.
 */
export function updateSystemState(
  filePath: string,
  logger: Pick<Logger, "warn">,
  subject: string,
  updater: (current: SystemState) => SystemState,
): Promise<SystemState | null> {
  return withStateLock(filePath, async () => {
    const current = await readSystemState(filePath, logger, subject);
    if (current === null) return null;
    const next = updater(current);
    await writeJsonFileAtomic(filePath, next);
    return next;
  });
}
