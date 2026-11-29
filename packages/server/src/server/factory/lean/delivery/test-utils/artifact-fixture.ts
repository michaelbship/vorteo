import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";
import { readArtifactEvidence } from "../adapters.js";

export const directoryLink = process.platform === "win32" ? "junction" : "dir";

export async function artifactFixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "lean-artifact-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const stable = path.join(root, "stable");
  const copy = path.join(stable, "20261126-161319-eee10bfe");
  const deps = path.join(root, "Syn3h-factory", "node_modules");
  const otherDeps = path.join(root, "trunk", "node_modules");
  for (const dir of [path.join(copy, "dist"), path.join(copy, ".wrangler"), deps, otherDeps]) {
    await mkdir(dir, { recursive: true });
  }
  await writeFile(path.join(copy, "dist", "index.html"), "<html>v26.11.2606</html>");
  await writeFile(path.join(copy, "wrangler.toml"), 'name = "syn3h"');
  await writeFile(path.join(copy, ".wrangler", "state"), "1");
  await writeFile(path.join(deps, ".package-lock.json"), '{"lockfileVersion":3}');
  await writeFile(path.join(otherDeps, ".package-lock.json"), '{"lockfileVersion":3}');
  await symlink(deps, path.join(copy, "node_modules"), directoryLink);
  const links = [{ name: "Syn3h-stable", target: stable }];
  const request = {
    link: "Syn3h-stable",
    artifact: "20261126-161319-eee10bfe",
    exclude: [".wrangler"],
    dependencies: { link: "node_modules", lockfile: ".package-lock.json" },
  };
  const read = () => readArtifactEvidence(links, request, deps);
  const before = await read();
  if ("notStarted" in before) throw new Error(before.notStarted);
  return { copy, deps, otherDeps, read, before };
}
