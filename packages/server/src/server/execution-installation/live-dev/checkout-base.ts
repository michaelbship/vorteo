import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gitProcessEnv } from "../../../utils/git-process-env.js";

const execFileAsync = promisify(execFile);

/** Every command in this module is git; it runs with the daemon's git environment. */
async function run(
  command: "git",
  args: string[],
  options: { timeout?: number; maxBuffer?: number },
): Promise<{ stdout: string; stderr: string }> {
  const locationArgs = args[0] === "-C" && args[1] !== undefined ? ["-C", args[1]] : [];
  return execFileAsync(command, args, { ...options, env: await gitProcessEnv({ locationArgs }) });
}
const FETCH_TIMEOUT_MS = 120_000;
/** Status requests poll these reads, so they get the short limit the other status reads use. */
const READ_TIMEOUT_MS = 5_000;

/** The installed build's commit cannot be reached, so the live checkout has nothing to start from. */
export class LiveCheckoutSourceMissing extends Error {
  constructor(
    readonly revision: string,
    readonly sourceDirectory: string,
  ) {
    super(`Commit ${revision} and its history are not in ${sourceDirectory} or on its origin`);
    this.name = "LiveCheckoutSourceMissing";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * The commit a release was built from, from the marker every installer build writes. Null when
 * the marker is absent or names no commit, as on releases from before the marker held one.
 */
export async function readInstalledRevision(release: string): Promise<string | null> {
  try {
    const marker: unknown = JSON.parse(
      await readFile(path.join(release, ".installer-release.json"), "utf8"),
    );
    const revision = isRecord(marker) ? marker.revision : null;
    return typeof revision === "string" && /^[0-9a-f]{40}$/.test(revision) ? revision : null;
  } catch {
    return null;
  }
}

export async function repositoryHasCommit(repository: string, revision: string): Promise<boolean> {
  try {
    await run("git", ["-C", repository, "cat-file", "-e", `${revision}^{commit}`], {
      timeout: READ_TIMEOUT_MS,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a live checkout can start from `revision`: the commit is there and so is its history,
 * up to a shallow clone's recorded cut. A commit fetched from a shallow checkout arrives without
 * its parents; a branch started on it breaks every later history walk and fetch.
 */
export async function repositoryCanStartFrom(
  repository: string,
  revision: string,
): Promise<boolean> {
  if (!(await repositoryHasCommit(repository, revision))) return false;
  try {
    await run("git", ["-C", repository, "rev-list", "--quiet", revision], {
      timeout: FETCH_TIMEOUT_MS,
    });
    return true;
  } catch {
    return false;
  }
}

async function isShallow(repository: string): Promise<boolean> {
  try {
    const { stdout } = await run(
      "git",
      ["-C", repository, "rev-parse", "--is-shallow-repository"],
      { timeout: READ_TIMEOUT_MS },
    );
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

/**
 * `probably-not` is a shallow clone where Git answers "not an ancestor": usually true, but the
 * commit can also sit behind the cut in the clone's history. `unknown` is a Git failure.
 */
export type Containment = "yes" | "no" | "probably-not" | "unknown";

/**
 * Whether the checkout's HEAD contains `revision`. A commit the repository does not hold is not
 * contained.
 */
export async function checkoutContainment(
  checkout: string,
  revision: string,
): Promise<Containment> {
  if (!(await repositoryHasCommit(checkout, revision))) return "no";
  try {
    await run("git", ["-C", checkout, "merge-base", "--is-ancestor", revision, "HEAD"], {
      timeout: READ_TIMEOUT_MS,
    });
    return "yes";
  } catch (error) {
    const notAncestor = isRecord(error) && error.code === 1;
    if (!notAncestor) return "unknown";
    return (await isShallow(checkout)) ? "probably-not" : "no";
  }
}

/**
 * Where a new live checkout starts. The live interface must match the running daemon, so it
 * starts from the installed build's commit, fetched from `origin` when the source folder lacks
 * it. Only a release whose marker names no commit starts from `main`. A named commit that
 * cannot be found is refused rather than replaced with `main`: a live interface built from
 * other code would talk to a daemon it was not written for.
 */
export async function liveCheckoutBase(
  sourceDirectory: string,
  installedRevision: string | null,
): Promise<string> {
  if (!installedRevision) return "origin/main";
  if (await repositoryCanStartFrom(sourceDirectory, installedRevision)) return installedRevision;
  try {
    await run("git", ["-C", sourceDirectory, "fetch", "--no-prune", "origin", installedRevision], {
      timeout: FETCH_TIMEOUT_MS,
    });
  } catch {
    // The commit was never published; the refusal below is the answer.
  }
  if (await repositoryCanStartFrom(sourceDirectory, installedRevision)) return installedRevision;
  throw new LiveCheckoutSourceMissing(installedRevision, sourceDirectory);
}
