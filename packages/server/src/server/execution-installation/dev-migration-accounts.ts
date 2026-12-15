import { constants as fsConstants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const MAX_SHARED_SETTINGS_BYTES = 8 * 1024 * 1024;
const MANAGED_ACCOUNT_DIR_RE = /^(claude-account-|codex-account-)[a-zA-Z0-9._-]+$/;

/**
 * Strictly non-secret slice of coordinator `shared-settings/state.json`.
 * Never reads or retains credentials, tokens, OAuth grants, or key material.
 */
const ProviderBindingsOnlySchema = z.object({
  providers: z
    .array(
      z.object({
        id: z.string().min(1),
        providerType: z.string().min(1),
        removed: z.boolean().optional(),
        accountId: z.string().optional(),
        accountSetup: z
          .object({
            provider: z.enum(["codex", "claude"]),
            creationId: z.string().min(1),
          })
          .optional(),
        bindings: z.record(z.string().min(1), z.string().min(1)),
      }),
    )
    .optional(),
});

export type ManagedAccountFamily = "claude" | "codex";

export interface DevAccountMapping {
  /** Maps a Dev managed providerId to its verified same-account Host providerId, or null if unmapped. */
  resolveManagedAccount(family: ManagedAccountFamily, devAccountId: string): string | null;
  /** True when a providerId refers to a Host-recognized managed account or built-in provider. */
  hasHostManagedAccount(family: ManagedAccountFamily, providerId: string): boolean;
}

export function managedAccountFamilyForProviderId(providerId: string): ManagedAccountFamily | null {
  if (providerId.startsWith("claude-account-")) return "claude";
  if (providerId.startsWith("codex-account-")) return "codex";
  return null;
}

async function listDirectSubdirNames(dirPath: string): Promise<Set<string>> {
  const names = new Set<string>();
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return names;
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.isSymbolicLink() && MANAGED_ACCOUNT_DIR_RE.test(entry.name)) {
      names.add(entry.name);
    }
  }
  return names;
}

async function readSharedSettingsBindings(stateDir: string): Promise<
  Array<{
    providerType: string;
    removed?: boolean;
    accountId?: string;
    accountSetup?: { provider: "codex" | "claude"; creationId: string };
    bindings: Record<string, string>;
  }>
> {
  const settingsFile = path.join(stateDir, "shared-settings", "state.json");
  let fh;
  try {
    fh = await open(settingsFile, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  } catch {
    return [];
  }
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size > MAX_SHARED_SETTINGS_BYTES) return [];
    const buf = Buffer.allocUnsafe(st.size);
    let offset = 0;
    while (offset < st.size) {
      const { bytesRead } = await fh.read(buf, offset, st.size - offset, null);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    const parsed = ProviderBindingsOnlySchema.safeParse(
      JSON.parse(buf.subarray(0, offset).toString("utf8")),
    );
    return parsed.success ? (parsed.data.providers ?? []) : [];
  } catch {
    return [];
  } finally {
    await fh.close().catch(() => {});
  }
}

/**
 * Resolves Dev -> Host managed-account mappings using only binding IDs from the coordinator's
 * non-secret `shared-settings/state.json` plus existing Host account directories (identity map).
 * Only maps across differing IDs when both bindings belong to the exact same non-removed
 * installation provider definition (same vendor and installation account).
 */
export async function loadDevAccountMapping(input: {
  stateDir: string;
  hostPaseoHome: string;
  devServerId?: string;
  hostServerId?: string;
}): Promise<DevAccountMapping> {
  const [hostClaudeDirs, hostCodexDirs, definitions] = await Promise.all([
    listDirectSubdirNames(path.join(input.hostPaseoHome, "claude-accounts")),
    listDirectSubdirNames(path.join(input.hostPaseoHome, "codex-accounts")),
    readSharedSettingsBindings(input.stateDir),
  ]);

  const claudeMap = new Map<string, string>();
  const codexMap = new Map<string, string>();
  const boundHostClaude = new Set<string>(hostClaudeDirs);
  const boundHostCodex = new Set<string>(hostCodexDirs);

  if (input.devServerId && input.hostServerId) {
    for (const def of definitions) {
      if (def.removed) continue;
      if (def.providerType !== "claude" && def.providerType !== "codex") continue;
      if (def.accountSetup && def.accountSetup.provider !== def.providerType) continue;
      const devBinding = def.bindings[input.devServerId];
      const hostBinding = def.bindings[input.hostServerId];
      if (!devBinding || !hostBinding) continue;
      if (def.providerType === "claude") {
        if (!MANAGED_ACCOUNT_DIR_RE.test(hostBinding) || !hostBinding.startsWith("claude-account-"))
          continue;
        claudeMap.set(devBinding, hostBinding);
        boundHostClaude.add(hostBinding);
      } else {
        if (!MANAGED_ACCOUNT_DIR_RE.test(hostBinding) || !hostBinding.startsWith("codex-account-"))
          continue;
        codexMap.set(devBinding, hostBinding);
        boundHostCodex.add(hostBinding);
      }
    }
  }

  return {
    resolveManagedAccount(family, devAccountId) {
      if (!MANAGED_ACCOUNT_DIR_RE.test(devAccountId)) return null;
      const explicit =
        family === "claude" ? claudeMap.get(devAccountId) : codexMap.get(devAccountId);
      if (explicit) return explicit;
      const hostDirs = family === "claude" ? hostClaudeDirs : hostCodexDirs;
      return hostDirs.has(devAccountId) ? devAccountId : null;
    },
    hasHostManagedAccount(family, providerId) {
      return family === "claude" ? boundHostClaude.has(providerId) : boundHostCodex.has(providerId);
    },
  };
}
