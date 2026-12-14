import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Environment for `expo export`. Metro's transform workers inherit NODE_OPTIONS;
 * at V8's default ~4 GB heap one worker ran out of memory on the generated protocol
 * validators and failed a Host install at random (job a32f29a1). The export alone
 * gets a larger heap; appended last so it wins over any inherited setting.
 */
export const WEB_EXPORT_HEAP_MB = 8192;

export function webExportEnvironment(env = process.env) {
  return {
    NODE_OPTIONS: [env.NODE_OPTIONS, `--max-old-space-size=${WEB_EXPORT_HEAP_MB}`]
      .filter(Boolean)
      .join(" "),
  };
}

function optionalStat(file) {
  return fs.lstat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
}

function manageableDirectory(stat) {
  return stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o700) === 0o700;
}

async function privateDirectory(directory) {
  const stat = await optionalStat(directory);
  return stat && manageableDirectory(stat) && (stat.mode & 0o077) === 0;
}

async function protectedReleaseRoot(directory, work, repository) {
  if (path.dirname(work) !== directory || (await fs.realpath(work)) !== work) return false;
  const source = await fs.realpath(repository);
  if (
    directory === source ||
    directory.startsWith(source + path.sep) ||
    source.startsWith(directory + path.sep)
  )
    return false;
  for (let current = directory; ; current = path.dirname(current)) {
    const stat = await fs.lstat(current);
    if (current === directory && !manageableDirectory(stat)) return false;
    const marker = path.join(current, ".git");
    const checkout = await optionalStat(marker);
    if (checkout && (!checkout.isDirectory() || (await optionalStat(path.join(marker, "HEAD")))))
      return false;
    const systemTemporary = current !== directory && stat.uid === 0 && (stat.mode & 0o1000) !== 0;
    if (
      !stat.isDirectory() ||
      (stat.uid !== process.getuid() && stat.uid !== 0) ||
      ((stat.mode & 0o022) !== 0 && !systemTemporary)
    )
      return false;
    if (current === path.dirname(current)) return true;
  }
}

// A retained slot contains a build key, FileStore buckets and regular transform files.
const cacheNames = [/^[a-f0-9]{64}$/, /^[a-f0-9]{2}$/, /^(?:[a-f0-9]{2})+$/];
async function safeCacheTree(directory, device, depth = 0) {
  for (const name of await fs.readdir(directory)) {
    if (!cacheNames[depth].test(name)) return false;
    const file = path.join(directory, name);
    const stat = await fs.lstat(file);
    if (stat.uid !== process.getuid() || stat.dev !== device || (stat.mode & 0o022) !== 0)
      return false;
    if (depth < 2) {
      if (
        !stat.isDirectory() ||
        (stat.mode & 0o700) !== 0o700 ||
        !(await safeCacheTree(file, device, depth + 1))
      )
        return false;
    } else if (!stat.isFile() || stat.nlink !== 1) return false;
  }
  return true;
}

async function takeRetainedCache(root, cache, device) {
  const directory = path.join(root, ".approved-metro-v1");
  await fs.mkdir(directory, { mode: 0o700, recursive: true });
  if (!(await privateDirectory(directory)) || (await fs.lstat(directory)).dev !== device) return;
  const slot = path.join(directory, "retained");
  const existing = await privateDirectory(slot);
  if (existing === null) return slot;
  if (!existing || (await fs.lstat(slot)).dev !== device || !(await safeCacheTree(slot, device)))
    return;
  // Move a complete cache into this job. Concurrent exporters never share a writer.
  await fs.rename(slot, cache);
  return slot;
}

// This helper does not inspect guest mounts. Guest confidentiality requires the
// release root to be outside every guest-readable mount, including read-only mounts.
// Processes with the Host UID can write structurally valid bytes.
export async function withApprovedWebExport(
  {
    work,
    releaseRoot,
    sourceRepository,
    sourceHash,
    commit,
    npmVersion,
    output,
    env = process.env,
  },
  exportWeb,
) {
  const job = await fs.lstat(work);
  if (!manageableDirectory(job) || (job.mode & 0o022) !== 0)
    throw new Error("Expected a protected approved build job");
  const inputs = Object.entries(env).filter(([name]) => name !== "PASEO_METRO_CACHE_DIRECTORY");
  const key = crypto
    .createHash("sha256")
    .update(
      JSON.stringify([
        sourceHash,
        commit,
        npmVersion,
        process.versions,
        process.arch,
        process.platform,
        os.release(),
        inputs.sort(([a], [b]) => a.localeCompare(b)),
      ]),
    )
    .digest("hex");
  let retained;
  for (let attempt = 0; ; attempt++) {
    const scratch = await fs.mkdtemp(path.join(work, ".metro-"));
    const cache = path.join(scratch, "cache");
    const transforms = path.join(cache, key);
    const attemptOutput = path.join(scratch, "export");
    let exportFailed = false;
    try {
      if (
        attempt === 0 &&
        (job.mode & 0o077) === 0 &&
        (await protectedReleaseRoot(releaseRoot, work, sourceRepository).catch(() => false))
      ) {
        retained = await takeRetainedCache(releaseRoot, cache, job.dev).catch(() => undefined);
      }
      const restored = Boolean(retained && (await privateDirectory(transforms).catch(() => false)));
      if (!restored) {
        await fs.rm(cache, { recursive: true, force: true });
        await fs.mkdir(transforms, { recursive: true, mode: 0o700 });
      }
      try {
        await exportWeb(
          {
            ...webExportEnvironment(env),
            TMPDIR: scratch,
            PASEO_METRO_CACHE_DIRECTORY: transforms,
          },
          attemptOutput,
        );
      } catch (error) {
        exportFailed = true;
        if (restored) continue;
        throw error;
      }
      await fs.rename(attemptOutput, output);
      if (retained) {
        // Another successful export can fill the slot first. Either result is reusable.
        await fs.rename(cache, retained).catch(() => {});
      }
      return;
    } finally {
      await fs.rm(scratch, { recursive: true, force: true }).catch((error) => {
        if (!exportFailed) throw error;
        // Leave inaccessible remnants in this job. The next attempt has its own scratch.
        console.warn(`Could not remove failed Metro scratch ${scratch}: ${error.message}`);
      });
    }
  }
}
