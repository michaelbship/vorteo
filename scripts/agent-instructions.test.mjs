import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, readlinkSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  VORTEO_FEATURES_SECTION,
  VORTEO_FEATURES_VERSION,
  withVorteoFeatures,
} from "./installation-agent.mjs";

// Always-loaded agent instructions cost context in every task. Move detail
// into owning docs and link to it instead of raising a budget.
const BUDGETS = [
  ["AGENTS.md", 32 * 1024],
  ["packages/app/AGENTS.md", 8 * 1024],
];

for (const [file, limit] of BUDGETS) {
  test(`${file} stays within ${limit / 1024} KiB`, () => {
    const size = statSync(file).size;
    assert.ok(
      size <= limit,
      `${file} is ${size} bytes; the budget is ${limit}. Move detail to docs/.`,
    );
  });
}

test("CLAUDE.md stays a pointer to AGENTS.md", () => {
  if (!existsSync("CLAUDE.md")) return;
  if (lstatSync("CLAUDE.md").isSymbolicLink()) {
    assert.equal(readlinkSync("CLAUDE.md"), "AGENTS.md");
    return;
  }
  assert.ok(statSync("CLAUDE.md").size <= 512, "Edit AGENTS.md; CLAUDE.md only links to it");
});

test("relative links in AGENTS.md resolve", () => {
  const text = readFileSync("AGENTS.md", "utf8");
  const missing = [...text.matchAll(/\]\(([^)#\s]+)(#[^)]*)?\)/g)]
    .map((match) => match[1])
    .filter((target) => !/^[a-z]+:/i.test(target))
    .filter((target) => !existsSync(path.resolve(target)));
  assert.deepEqual(missing, []);
});

// The System Mechanic offers the Vorteo features note through an owner-approved instruction
// request. A note already present, even one the owner edited, must never be proposed again.
test("the Vorteo features note is proposed only when missing or out of date", () => {
  const added = withVorteoFeatures("Standing rules.");
  assert.equal(added.status, "add");
  assert.deepEqual(withVorteoFeatures(added.text), {
    status: "current",
    version: VORTEO_FEATURES_VERSION,
  });
  const edited = added.text.replace("- These rules", "- My notes first. These rules");
  assert.equal(withVorteoFeatures(edited).status, "current");
  const older = added.text.replace(`version ${VORTEO_FEATURES_VERSION}.`, "version 0.");
  assert.deepEqual(withVorteoFeatures(older), { status: "update", version: 0, text: added.text });
  const twice = `${added.text}\n${VORTEO_FEATURES_SECTION}\n`;
  assert.deepEqual(withVorteoFeatures(twice), { status: "damaged" });
});
