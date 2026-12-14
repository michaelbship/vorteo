import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { ensureFreshDeclarations, staleTargets, TARGETS } from "./ensure-fresh-declarations.mjs";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A repository with every source, required output, and stamp folder stamped at `stampedAt` seconds. */
function fixture(stampedAt, outputMtime = stampedAt) {
  const root = mkdtempSync(path.join(tmpdir(), "fresh-declarations-"));
  roots.push(root);
  for (const target of TARGETS) {
    for (const source of target.sources) {
      mkdirSync(path.join(root, source), { recursive: true });
      const file = path.join(root, source, "index.ts");
      writeFileSync(file, "export {};\n");
      utimesSync(file, 100, 100);
    }
    for (const relOutput of target.requiredOutputs ?? []) {
      if (outputMtime === null || outputMtime === undefined) continue;
      const outputPath = path.join(root, relOutput);
      mkdirSync(path.dirname(outputPath), { recursive: true });
      writeFileSync(outputPath, "export {};\n");
      utimesSync(outputPath, outputMtime, outputMtime);
    }
    mkdirSync(path.join(root, target.stamp), { recursive: true });
    if (stampedAt !== undefined) {
      const stamp = path.join(root, target.stamp, ".vorteo-build-stamp");
      writeFileSync(stamp, "stamp\n");
      utimesSync(stamp, stampedAt, stampedAt);
    }
  }
  return root;
}

const touch = (root, source, at = 500) => {
  const file = path.join(root, source, "changed.ts");
  writeFileSync(file, "export const changed = 1;\n");
  utimesSync(file, at, at);
};

test("nothing is rebuilt when every build and required generated output is newer than its sources", () => {
  const root = fixture(200);
  const runs = [];
  expect(ensureFreshDeclarations(root, (script) => runs.push(script))).toEqual([]);
  expect(runs).toEqual([]);
});

test("regenerating compiler input does not invalidate declarations", () => {
  const root = fixture(200);
  const outputDir = "packages/protocol/codegen/generated";
  mkdirSync(path.join(root, outputDir), { recursive: true });
  touch(root, outputDir);
  expect(staleTargets(root)).toEqual([]);
});

test("a changed client or relay source rebuilds the client chain once", () => {
  const root = fixture(200);
  touch(root, "packages/relay/src");
  expect(staleTargets(root)).toEqual(["client"]);
  const runs = [];
  expect(ensureFreshDeclarations(root, (script) => runs.push(script))).toEqual(["client"]);
  expect(runs).toEqual(["build:client"]);
  // Both stamps are fresh afterwards, so the next commit rebuilds nothing.
  expect(staleTargets(root)).toEqual([]);
});

test("a changed protocol source rebuilds through client and plugin, covering protocol", () => {
  const root = fixture(200);
  touch(root, "packages/protocol/src");
  expect(staleTargets(root)).toEqual(["protocol", "client", "plugin"]);
  const runs = [];
  ensureFreshDeclarations(root, (script) => {
    runs.push(script);
    if (script === "build:client" || script === "build:protocol") {
      for (const relOutput of TARGETS[0].requiredOutputs ?? []) {
        const outputPath = path.join(root, relOutput);
        mkdirSync(path.dirname(outputPath), { recursive: true });
        writeFileSync(outputPath, "export {};\n");
      }
    }
  });
  expect(runs).toEqual(["build:client", "build:plugin"]);
  expect(staleTargets(root)).toEqual([]);
});

test("a stale or missing generated AOT validator marks protocol stale even when the stamp is newer", () => {
  const missingOutputRoot = fixture(200, null);
  expect(staleTargets(missingOutputRoot)).toEqual(["protocol"]);

  const staleOutputRoot = fixture(600, 50);
  expect(staleTargets(staleOutputRoot)).toEqual(["protocol"]);
});

test("a changed plugin source rebuilds only plugin", () => {
  const root = fixture(200);
  touch(root, "packages/plugin/src");
  expect(staleTargets(root)).toEqual(["plugin"]);
  const runs = [];
  expect(ensureFreshDeclarations(root, (script) => runs.push(script))).toEqual(["plugin"]);
  expect(runs).toEqual(["build:plugin"]);
  expect(staleTargets(root)).toEqual([]);
});

test("a missing stamp counts as stale", () => {
  const root = fixture(undefined);
  expect(staleTargets(root)).toEqual(["protocol", "client", "plugin"]);
});
