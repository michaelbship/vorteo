import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import type { InstallationConfig } from "../config.js";
import { snapshotSources } from "../snapshots.js";

async function physicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    return resolve(path);
  }
}

function isInside(path: string, directory: string): boolean {
  const offset = relative(directory, path);
  return offset === "" || (!isAbsolute(offset) && offset.split(/[\\/]/u)[0] !== "..");
}

/** The coordinator keeps gateway keys outside captured and restored installation directories. */
export async function gatewaySecretStateFile(config: InstallationConfig): Promise<string | null> {
  const installation = z.uuid().safeParse(config.public.installationId);
  if (!installation.success) return null;
  const parent = dirname(await physicalPath(config.stateDir));
  const directory = join(parent, `.vorteo-gateway-keys-${installation.data}`);
  const directories = snapshotSources(config, config.stateDir).filter(
    (source) => source.type === "directory",
  );
  const roots = await Promise.all(directories.map((source) => physicalPath(source.path)));
  if (roots.some((root) => isInside(directory, root))) return null;
  return join(directory, "state.json");
}
