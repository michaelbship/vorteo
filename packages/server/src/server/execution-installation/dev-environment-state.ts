import { DevMigrationStateSchema } from "@getpaseo/protocol/dev-environment";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { readOptionalPrivateBootstrapConfiguration } from "./coordinator-bootstrap-private-configuration.js";

export class DevEnvironmentConflict extends Error {}

const target = z.strictObject({
  docker: z.string().startsWith("/"),
  socket: z.string().startsWith("/"),
  containerId: z.string().regex(/^[a-f0-9]{64}$/),
});
const recordSchema = z.strictObject({
  version: z.literal(1),
  installationId: z.string().min(1),
  environmentId: z.string().min(1),
  revision: z.uuid(),
  state: z.enum(["active", "ignored", "removing", "removed", "converted"]),
  target: target.optional(),
  recoveryImageId: z
    .string()
    .regex(/^sha256:[a-f0-9]{64}$/)
    .optional(),
  detail: z.string().optional(),
  skipUnavailableMigration: z.boolean().optional(),
  migration: DevMigrationStateSchema.optional(),
});
export type DevEnvironmentRecord = z.infer<typeof recordSchema>;
export type DevContainerTarget = z.infer<typeof target>;

function file(stateDir: string) {
  return path.join(stateDir, "dev-environment.json");
}

/** An invalid or foreign marker must never turn an ignored installation back on. */
export function readDevEnvironmentJournal(
  stateDir: string,
  installationId: string,
): DevEnvironmentRecord | undefined {
  const location = file(stateDir);
  const data = readOptionalPrivateBootstrapConfiguration(location, process.getuid?.());
  if (data === undefined) return undefined;
  const result = recordSchema.parse(data);
  if (result.installationId !== installationId)
    throw new DevEnvironmentConflict("The Dev environment belongs to a different installation.");
  return result;
}

/** Returned only for records that suppress Dev participation. */
export function readDevEnvironmentRecord(stateDir: string, installationId: string) {
  const record = readDevEnvironmentJournal(stateDir, installationId);
  return record?.state === "active" ? undefined : record;
}

export async function writeDevEnvironmentRecord(stateDir: string, record: DevEnvironmentRecord) {
  const parent = await lstat(stateDir);
  if (
    (await realpath(stateDir)) !== stateDir ||
    !parent.isDirectory() ||
    parent.uid !== process.getuid!() ||
    (parent.mode & 0o077) !== 0
  )
    throw new DevEnvironmentConflict(
      "Dev participation requires a private, owned coordinator state directory.",
    );
  const temp = file(stateDir) + "." + randomUUID();
  const fd = await open(
    temp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    try {
      await fd.writeFile(JSON.stringify(recordSchema.parse(record)) + "\n");
      await fd.sync();
    } finally {
      await fd.close();
    }
    await rename(temp, file(stateDir));
    const dir = await open(stateDir, constants.O_RDONLY);
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
  } finally {
    await rm(temp, { force: true });
  }
}
