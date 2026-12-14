import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { withApprovedWebExport } from "./lib/web-export.mjs";

test("approved exports lease only a private cache for matching build inputs", async (t) => {
  const fixture = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "approved-export-")));
  t.after(() => fs.rm(fixture, { recursive: true, force: true }));
  const releaseRoot = path.join(fixture, "releases");
  const sourceRepository = path.join(fixture, "source");
  await fs.mkdir(releaseRoot, { mode: 0o700 });
  await fs.mkdir(sourceRepository);
  const env = { APP_VARIANT: "production", PASEO_METRO_CACHE_DIRECTORY: sourceRepository };
  const input = {
    releaseRoot,
    sourceRepository,
    env,
    commit: "a".repeat(40),
    sourceHash: "b".repeat(64),
    npmVersion: "10",
  };
  async function build(overrides, action) {
    const work = await fs.mkdtemp(path.join(releaseRoot, "job-"));
    return withApprovedWebExport({ ...input, work, ...overrides }, async (settings) => {
      const cache = settings.PASEO_METRO_CACHE_DIRECTORY;
      assert.ok(cache.startsWith(work + path.sep));
      assert.equal(cache, await fs.realpath(cache));
      return action(path.join(cache, "transform"));
    });
  }
  const cold = async (file) => {
    await assert.rejects(fs.access(file), { code: "ENOENT" });
    await fs.writeFile(file, "reviewed");
  };
  const warm = async (file) => assert.equal(await fs.readFile(file, "utf8"), "reviewed");
  await fs.writeFile(path.join(sourceRepository, "transform"), "untrusted");
  await build({}, cold);
  await build({ env: { ...env, PASEO_METRO_CACHE_DIRECTORY: fixture } }, warm);
  await build({}, async (file) => {
    await warm(file);
    await build({}, cold);
    await warm(file);
  });
  const checkoutMarker = path.join(fixture, ".git");
  await fs.writeFile(checkoutMarker, "gitdir: fixture");
  await build({}, cold);
  await fs.rm(checkoutMarker);
  await build({}, warm);
  for (const overrides of [
    { commit: "c".repeat(40) },
    { sourceHash: "d".repeat(64) },
    { npmVersion: "11" },
    { env: { ...env, EXPO_PUBLIC_THEME: "other" } },
  ]) {
    await build(overrides, cold);
    await build({}, cold);
  }
  await assert.rejects(
    build({}, async (file) => {
      await warm(file);
      await fs.writeFile(file, "unfinished");
      throw new Error("interrupted export");
    }),
    /interrupted export/,
  );
  await build({}, cold);
  const namespace = path.join(releaseRoot, ".approved-metro-v1");
  const slot = path.join(namespace, "retained");
  const [key] = await fs.readdir(slot);
  const cached = path.join(slot, key, "transform");
  await fs.rm(cached);
  await fs.symlink(path.join(sourceRepository, "transform"), cached);
  await build({}, cold);
  assert.equal(await fs.readFile(path.join(sourceRepository, "transform"), "utf8"), "untrusted");
  await fs.chmod(namespace, 0o777);
  await build({}, cold);
  await fs.rename(namespace, path.join(fixture, "saved"));
  await fs.symlink(sourceRepository, namespace);
  await build({}, cold);
  assert.deepEqual(await fs.readdir(sourceRepository), ["transform"]);
});
