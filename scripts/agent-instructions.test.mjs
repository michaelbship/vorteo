import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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
  assert.deepEqual(withVorteoFeatures(older), {
    status: "update",
    version: 0,
    replaces: older.slice("Standing rules.\n\n".length).trimEnd(),
    text: added.text,
  });
  const twice = `${added.text}\n${VORTEO_FEATURES_SECTION}\n`;
  assert.deepEqual(withVorteoFeatures(twice), { status: "damaged" });
});

// Builds submits the file this command writes. It must never write through a symlink or reuse an
// earlier file, so a leftover proposal can never be mistaken for a fresh one.
test("prepare-instructions-section writes only a fresh, owner-only proposal", async (t) => {
  let instructions = "Standing rules.";
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ revision: 7, settings: { appendSystemPrompt: instructions } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const dir = mkdtempSync(path.join(tmpdir(), "features-note-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = path.join(dir, "client.json");
  const origin = `http://127.0.0.1:${server.address().port}`;
  writeFileSync(config, JSON.stringify({ origin, token: "test", kind: "host-agent" }));
  const client = fileURLToPath(new URL("./installation-agent.mjs", import.meta.url));
  const prepare = (output) =>
    promisify(execFile)(process.execPath, [
      client,
      "prepare-instructions-section",
      "--config",
      config,
      "--output",
      output,
    ]).then(
      ({ stdout }) => JSON.parse(stdout),
      () => "refused",
    );

  const target = path.join(dir, "elsewhere");
  writeFileSync(target, "keep");
  symlinkSync(target, path.join(dir, "link"));
  assert.equal(await prepare(path.join(dir, "link")), "refused");
  assert.equal(readFileSync(target, "utf8"), "keep");

  const proposal = path.join(dir, "proposal.txt");
  assert.equal((await prepare(proposal)).proposal, proposal);
  assert.equal(statSync(proposal).mode & 0o777, 0o600);

  instructions = readFileSync(proposal, "utf8");
  assert.equal(await prepare(proposal), "refused");
});
