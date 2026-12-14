import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { setImmediate as yieldToLoop } from "node:timers/promises";
import {
  DASHBOARD_SCOPE_MAX_HOURS,
  type DashboardSample,
  type DashboardScope,
} from "@getpaseo/protocol/messages";
import { z } from "zod";

const HOUR_MS = 3_600_000;
const HOURS_PER_DAY = 24;
const DEFAULT_HOURS = 7 * HOURS_PER_DAY;
const MAX_CONCURRENT_READS = 4;
const dayDatabaseName = /^(\d+)\.sqlite(?:-journal)?$/;

interface Statement {
  run(...parameters: Array<string | number>): void;
  all(...parameters: Array<string | number>): unknown[];
}

interface Database {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  close(): void;
}

interface SqliteModule {
  DatabaseSync: new (file: string, options?: { readOnly: boolean }) => Database;
}

export interface DashboardScopedObservation {
  scope: DashboardScope;
  values: Record<string, number>;
}

function loadSqlite(): SqliteModule | null {
  try {
    return createRequire(import.meta.url)("node:sqlite");
  } catch {
    return null;
  }
}

const sqlite = loadSqlite();
export const dashboardScopedHistoryAvailable = sqlite !== null;
let activeReads = 0;

const rowSchema = z.object({
  at: z.number().int(),
  valuesJson: z.string(),
});
const valuesSchema = z.object({
  threads: z.number().int().nonnegative(),
  reporting: z.number().int().nonnegative(),
  tokens: z.number().optional(),
  apiUsd: z.number().optional(),
});

function directory(home: string) {
  return path.join(home, "dashboard", "scopes");
}

async function listDays(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

export async function writeDashboardScopeHistory(
  home: string,
  at: number,
  observations: Iterable<DashboardScopedObservation>,
  signal: AbortSignal,
): Promise<void> {
  if (!sqlite) return;
  const hour = Math.floor(at / HOUR_MS);
  const day = Math.floor(hour / HOURS_PER_DAY);
  const dir = directory(home);
  signal.throwIfAborted();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  signal.throwIfAborted();
  const db = new sqlite.DatabaseSync(path.join(dir, `${day}.sqlite`));
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS observations (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      hour INTEGER NOT NULL,
      at INTEGER NOT NULL,
      valuesJson TEXT NOT NULL,
      PRIMARY KEY (kind, id, hour)
    ) WITHOUT ROWID`);
    const insert = db.prepare(
      "INSERT OR IGNORE INTO observations (kind, id, hour, at, valuesJson) VALUES (?, ?, ?, ?, ?)",
    );
    db.exec("BEGIN IMMEDIATE");
    try {
      let written = 0;
      for (const { scope, values } of observations) {
        if (++written % 500 === 0) {
          await yieldToLoop();
          signal.throwIfAborted();
        }
        insert.run(scope.kind, scope.id, hour, at, JSON.stringify(values));
      }
      signal.throwIfAborted();
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }

  const keepSince = hour - DASHBOARD_SCOPE_MAX_HOURS + 1;
  for (const name of await listDays(dir)) {
    signal.throwIfAborted();
    const match = dayDatabaseName.exec(name);
    if (match && (Number(match[1]) + 1) * HOURS_PER_DAY <= keepSince)
      await rm(path.join(dir, name), { force: true });
  }
}

interface DashboardScopedRead {
  home: string;
  scope: DashboardScope;
  hours?: number;
  now?: number;
  signal: AbortSignal;
}

async function openDayForRead(driver: SqliteModule, file: string): Promise<Database | undefined> {
  try {
    return new driver.DatabaseSync(file, { readOnly: true });
  } catch (openError) {
    // SQLite reports the same open error for missing and inaccessible files.
    try {
      await stat(file);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
    throw openError;
  }
}

export async function readDashboardScopeHistory({
  home,
  scope,
  hours = DEFAULT_HOURS,
  now = Date.now(),
  signal,
}: DashboardScopedRead): Promise<DashboardSample[]> {
  if (!sqlite) throw new Error("Scoped dashboard history is unavailable.");
  if (!Number.isInteger(hours) || hours < 1 || hours > DASHBOARD_SCOPE_MAX_HOURS)
    throw new RangeError("Scoped dashboard history range is out of bounds.");
  if (activeReads >= MAX_CONCURRENT_READS)
    throw new Error("Too many scoped dashboard reads are in progress.");
  activeReads++;
  try {
    signal.throwIfAborted();
    const hour = Math.floor(now / HOUR_MS);
    const since = hour - hours + 1;
    const firstDay = Math.floor(since / HOURS_PER_DAY);
    const lastDay = Math.floor(hour / HOURS_PER_DAY);
    const dir = directory(home);
    const samples: DashboardSample[] = [];
    for (let day = firstDay; day <= lastDay; day++) {
      signal.throwIfAborted();
      const file = path.join(dir, `${day}.sqlite`);
      const db = await openDayForRead(sqlite, file);
      if (!db) continue;
      try {
        const rows = db
          .prepare(
            "SELECT at, valuesJson FROM observations WHERE kind = ? AND id = ? AND hour BETWEEN ? AND ? ORDER BY hour",
          )
          .all(scope.kind, scope.id, since, hour);
        for (const unparsed of rows) {
          const row = rowSchema.parse(unparsed);
          samples.push({
            at: new Date(row.at).toISOString(),
            values: valuesSchema.parse(JSON.parse(row.valuesJson)),
            unavailable: [],
          });
        }
      } finally {
        db.close();
      }
      await yieldToLoop();
    }
    signal.throwIfAborted();
    return samples;
  } finally {
    activeReads--;
  }
}
