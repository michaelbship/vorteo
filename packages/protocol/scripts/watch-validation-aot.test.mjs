import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { GENERATED_AOT_OUTPUTS, isGeneratedAotStale } from "./watch-validation-aot.mjs";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function createProtocolFixture({ sourceAt = 100, outputAt = 200, omitOutputs = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "watch-aot-"));
  roots.push(root);
  mkdirSync(path.join(root, "src"), { recursive: true });
  const msgFile = path.join(root, "src/messages.ts");
  writeFileSync(msgFile, "export const x = 1;\n");
  utimesSync(msgFile, sourceAt, sourceAt);

  if (!omitOutputs) {
    for (const relOutput of GENERATED_AOT_OUTPUTS) {
      const fullPath = path.join(root, relOutput);
      mkdirSync(path.dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, "export {};\n");
      utimesSync(fullPath, outputAt, outputAt);
    }
  }
  return root;
}

test("isGeneratedAotStale returns false when generated AOT outputs are newer than protocol sources", async () => {
  const root = createProtocolFixture({ sourceAt: 100, outputAt: 200 });
  expect(await isGeneratedAotStale(root)).toBe(false);
});

test("isGeneratedAotStale returns true when generated AOT outputs are missing", async () => {
  const root = createProtocolFixture({ omitOutputs: true });
  expect(await isGeneratedAotStale(root)).toBe(true);
});

test("isGeneratedAotStale returns true when a protocol source is newer than generated AOT outputs", async () => {
  const root = createProtocolFixture({ sourceAt: 500, outputAt: 200 });
  expect(await isGeneratedAotStale(root)).toBe(true);
});
