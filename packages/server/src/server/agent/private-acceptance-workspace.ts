import { createHash } from "node:crypto";
import { lstat, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Logger } from "pino";
import { resolvePaseoHome } from "../paseo-home.js";
import { PRIVATE_DIRECTORY_MODE, PRIVATE_FILE_MODE } from "../private-files.js";

type AcceptanceNativeProvider = "claude" | "codex";

function nativeCustodyFile(provider: AcceptanceNativeProvider, sessionId: string): string {
  const identity = createHash("sha256").update(`${provider}\0${sessionId}`).digest("hex");
  return path.join(resolvePaseoHome(), "factory", "lean", "private-native-sessions", identity);
}

/** Keep native transcript custody independently of daemon agent records and of agent pruning. */
export async function protectAcceptanceNativeSession(
  provider: AcceptanceNativeProvider,
  id: string,
) {
  const file = nativeCustodyFile(provider, id);
  await mkdir(path.dirname(file), { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  try {
    await writeFile(file, "", { mode: PRIVATE_FILE_MODE, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

export async function isPrivateAcceptanceNativeSession(
  provider: AcceptanceNativeProvider,
  id: string,
) {
  try {
    await lstat(nativeCustodyFile(provider, id));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Recognize the daemon's private Acceptance checkout, including native import metadata. */
export function isPrivateAcceptanceWorkspace(cwd: string): boolean {
  const normalized = process.platform === "win32" ? cwd.replaceAll("\\", "/").toLowerCase() : cwd;
  return /(?:^|\/)factory\/lean\/runner-workspaces\/[a-f0-9]{64}\/acceptance-private-\d+-[a-f0-9]{40}$/u.test(
    normalized,
  );
}

export function privateAcceptanceLogger(
  logger: Logger,
  cwd: string,
  bindings: Record<string, unknown>,
) {
  return logger.child(
    bindings,
    isPrivateAcceptanceWorkspace(cwd) ? { level: "silent" } : undefined,
  );
}
