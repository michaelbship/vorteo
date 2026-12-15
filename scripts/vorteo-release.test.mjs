import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
  parseGitHubRemote,
  requiredCheckApp,
  requiredChecks,
  summarizeChecks,
} from "./lib/github.mjs";
import { contains, loadRulesets, planSync, validateRuleset } from "./sync-github-rulesets.mjs";
import {
  jobGuards,
  matchesFilters,
  parseTriggers,
  requiresUpstream,
  startsOnTag,
} from "./lib/workflow-triggers.mjs";
import {
  createAcceptanceReceipt,
  verifyAcceptanceReceipt,
  ReleaseRefusal,
  RELEASE_BRANCHES,
  createTag,
  createRelease,
  curatedReleaseNotes,
  latestFor,
  parseInstalled,
  parseRemoteTags,
  prepareTag,
  prepareVersion,
  releaseNotes,
  tagName,
} from "./vorteo-release.mjs";
import { changelogEntries } from "./vorteo-version.mjs";

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const run = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

// A bare origin whose main carries versioned commits, and a clone of it.
function fixture() {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "vorteo-release-")));
  roots.push(root);
  const origin = path.join(root, "origin.git");
  const clone = path.join(root, "clone");
  run(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  run(root, "clone", "--quiet", origin, clone);
  for (const [key, value] of [
    ["user.name", "Test"],
    ["user.email", "test@example.invalid"],
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
    ["core.hooksPath", "/dev/null"],
  ]) {
    run(clone, "config", key, value);
  }
  return { root, origin, clone };
}

// Commits a release preparation for `version`, or an ordinary change with `label` Unreleased.
function versionCommit(clone, version, { push = true, label = version } = {}) {
  const changelog = path.join(clone, "VORTEO_CHANGELOG.md");
  let previous = "# Vorteo changelog\n";
  try {
    previous = readFileSync(changelog, "utf8");
  } catch {}
  const [intro, ...entries] = previous.split(/^(?=## )/m);
  writeFileSync(path.join(clone, "package.json"), `${JSON.stringify({ version })}\n`);
  writeFileSync(
    changelog,
    `${intro.trimEnd()}\n\n## ${label} - 2026-10-30\n\n- Change ${label}\n\n${entries.join("")}`,
  );
  run(clone, "add", ".");
  run(clone, "commit", "--quiet", "-m", `Version ${version} ${label}`);
  if (push) run(clone, "push", "--quiet", "origin", "HEAD:main");
  return run(clone, "rev-parse", "HEAD");
}

function gitleaksEnv(root) {
  const bin = path.join(root, "gitleaks");
  writeFileSync(bin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return { ...process.env, PASEO_GITLEAKS_BIN: bin };
}

test("discovery offers the newest newer tag; beta also follows stable", () => {
  const tags = parseRemoteTags(
    [
      "aaa\trefs/tags/release-26.10.3000-beta",
      "a1a\trefs/tags/release-26.10.3000-beta^{}",
      "bbb\trefs/tags/release-26.10.3000",
      "b1b\trefs/tags/release-26.10.3000^{}",
      "ccc\trefs/tags/release-26.11.100-beta",
      "ddd\trefs/tags/v0.7.2",
      "eee\trefs/tags/release-oops",
      "fff\trefs/tags/release-957",
    ].join("\n"),
  );
  assert.deepEqual(
    tags.map((tag) => [tag.name, tag.commit]),
    [
      ["release-26.11.100-beta", "ccc"],
      ["release-26.10.3000", "b1b"],
      ["release-26.10.3000-beta", "a1a"],
    ],
  );
  // Installations from before calendar versions are offered the first release.
  assert.equal(latestFor(tags, "stable", "0.11.0-beta.3.vorteo.957").name, "release-26.10.3000");
  assert.equal(latestFor(tags, "stable", null).name, "release-26.10.3000");
  assert.equal(latestFor(tags, "stable", "26.10.3000"), null);
  assert.equal(latestFor(tags, "beta", "26.10.3000").name, "release-26.11.100-beta");
  assert.equal(latestFor(tags, "beta", "26.11.100"), null);
  assert.throws(() => latestFor(tags, "nightly"), /beta or stable/);
  assert.equal(parseInstalled("26.10.3001"), "26.10.3001");
  assert.equal(parseInstalled("0.11.0-beta.3.vorteo.922"), "0.11.0-beta.3.vorteo.922");
  assert.equal(parseInstalled(undefined), null);
  assert.throws(() => parseInstalled("930"), /not an installed Vorteo version/);
  assert.deepEqual(RELEASE_BRANCHES, { beta: "main", stable: "main" });
});

test("release notes cover the entries of every release since the previous tag", () => {
  const changelog = [
    "# Vorteo changelog",
    "## Unreleased - 2026-11-02\n\n- Pending",
    "## 26.11.200 - 2026-11-02\n\n- Prepare 26.11.200",
    "## Unreleased - 2026-11-01\n\n- Fix in 26.11.200",
    "## 26.11.100 - 2026-11-01\n\n- Prepare 26.11.100",
    "## 26.10.3000 - 2026-10-30\n\n- Calendar versions",
    "## 0.11.0-beta.3.vorteo.957 - 2026-10-30\n\n- Legacy",
  ].join("\n\n");
  const notes = releaseNotes(changelog, "26.10.3000", "26.11.200");
  assert.match(notes, /Prepare 26\.11\.200[\s\S]*Fix in 26\.11\.200[\s\S]*Prepare 26\.11\.100/);
  assert.doesNotMatch(notes, /Pending|Calendar versions|Legacy/);
  const first = releaseNotes(changelog, null, "26.10.3000");
  assert.match(first, /Calendar versions/);
  assert.doesNotMatch(first, /Legacy|26\.11/);
  assert.match(releaseNotes(changelog, null, "26.11.200", 1), /And 3 earlier entries/);
});

test("prepare picks the next build; tags go only on prepared commits, never repeat, and stable needs beta", () => {
  const { root, clone } = fixture();
  const env = gitleaksEnv(root);
  const legacy = versionCommit(clone, "0.11.0-beta.3.vorteo.957");
  assert.throws(
    () => prepareTag({ cwd: clone, channel: "beta", commit: legacy }),
    /not a calendar version/,
  );
  const first = versionCommit(clone, "26.10.3000");
  assert.throws(() => prepareTag({ cwd: clone, channel: "beta" }), /--commit/);
  assert.throws(
    () => prepareTag({ cwd: clone, channel: "stable", commit: "HEAD" }),
    /needs release-26\.10\.3000-beta/,
  );
  run(clone, "switch", "--quiet", "--detach", legacy);
  const divergent = versionCommit(clone, "26.10.2900", { push: false });
  run(clone, "switch", "--quiet", "main");
  assert.throws(
    () =>
      prepareTag({
        cwd: clone,
        channel: "beta",
        commit: first,
        upgradeFrom: legacy + "," + divergent,
      }),
    /cannot preserve installed source/,
  );
  assert.equal(run(clone, "tag", "--list"), "");
  const beta = prepareTag({ cwd: clone, channel: "beta", commit: first, upgradeFrom: legacy });
  assert.equal(beta.name, "release-26.10.3000-beta");
  assert.equal(beta.previous, null);
  assert.equal(createTag(beta, env).commit, first);
  assert.throws(
    () => prepareTag({ cwd: clone, channel: "beta", commit: "HEAD" }),
    /permanent; fix forward/,
  );
  const stable = prepareTag({ cwd: clone, channel: "stable", commit: "HEAD" });
  assert.equal(createTag(stable, env).commit, first);
  // A later commit keeps the version but is not that release.
  versionCommit(clone, "26.10.3000", { label: "Unreleased" });
  assert.throws(
    () => prepareTag({ cwd: clone, channel: "beta", commit: "HEAD" }),
    /Unreleased changes above 26\.10\.3000/,
  );
  // A commit that has not reached the release branch cannot be tagged.
  versionCommit(clone, "26.10.3001", { push: false });
  assert.throws(
    () => prepareTag({ cwd: clone, channel: "beta", commit: "HEAD" }),
    /not on origin\/main/,
  );
  run(clone, "push", "--quiet", "origin", "HEAD:main");
  const second = prepareTag({ cwd: clone, channel: "beta", commit: "HEAD" });
  createTag(second, env);
  assert.equal(second.previous, "26.10.3000");
  // An older commit can no longer be tagged once a newer one is.
  assert.throws(
    () => prepareTag({ cwd: clone, channel: "beta", commit: first }),
    /already exists|already as new/,
  );
  // The release branch is explicit per channel and can be overridden.
  assert.throws(
    () =>
      prepareTag({
        cwd: clone,
        channel: "stable",
        commit: "HEAD",
        branch: "production",
      }),
    /production/,
  );
  // prepare sets one build past every tag and the current version on the same day.
  {
    const { clone: prepared } = fixture();
    const manifest = (version) => ({ name: "root", version, workspaces: [] });
    writeFileSync(
      path.join(prepared, "package.json"),
      `${JSON.stringify(manifest("0.11.0-beta.3.vorteo.957"))}\n`,
    );
    writeFileSync(
      path.join(prepared, "package-lock.json"),
      `${JSON.stringify({
        version: "0.11.0-beta.3.vorteo.957",
        packages: { "": {} },
      })}\n`,
    );
    // Fragments fold into the new entry above existing Unreleased entries, then disappear.
    writeFileSync(
      path.join(prepared, "VORTEO_CHANGELOG.md"),
      "# Vorteo changelog\n\n## Unreleased - 2026-10-29\n\n- Older entry\n",
    );
    mkdirSync(path.join(prepared, "docs"));
    writeFileSync(path.join(prepared, "docs", "vorteo-customizations.md"), "# Inventory\n\nBody\n");
    mkdirSync(path.join(prepared, "changes"));
    const fragment = (name, notes, review) =>
      writeFileSync(
        path.join(prepared, "changes", name),
        `${notes}\n\n## Maintenance review\n\n${review}\n`,
      );
    fragment(
      "2026-10-29-old.md",
      "### Fixes\n\n- Old fix\n\n### Features\n\n- Old feature",
      "Old.",
    );
    fragment("2026-10-30-new.md", "### Fixes\n\n- New fix", "New.");
    run(prepared, "add", ".");
    run(prepared, "commit", "--quiet", "-m", "legacy");
    const day = { cwd: prepared, channel: "beta", date: "2026-10-30" };
    const folded = prepareVersion({ ...day, tags: [] });
    assert.equal(folded.version, "26.10.3000");
    assert.equal(folded.fragments.length, 2);
    const changelog = readFileSync(path.join(prepared, "VORTEO_CHANGELOG.md"), "utf8");
    assert.equal(
      changelog,
      "# Vorteo changelog\n\n## 26.10.3000 - 2026-10-30\n\n### Fixes\n\n- New fix\n- Old fix\n\n### Features\n\n- Old feature\n\n## Unreleased - 2026-10-29\n\n- Older entry\n",
    );
    // The tag check still finds the version at the top.
    assert.equal(changelogEntries(changelog)[0].label, "26.10.3000");
    assert.equal(
      readFileSync(path.join(prepared, "docs", "vorteo-customizations.md"), "utf8"),
      "# Inventory\n\nMaintenance review (2026-10-30): New.\n\nMaintenance review (2026-10-29): Old.\n\nBody\n",
    );
    assert.deepEqual(readdirSync(path.join(prepared, "changes")), []);
    run(prepared, "commit", "--quiet", "-am", "prepare");
    const tags = [{ version: "26.10.3001" }, { version: "26.10.2999" }];
    const next = prepareVersion({ ...day, tags });
    assert.equal(next.version, "26.10.3002");
    assert.equal(next.previous, "26.10.3000");
    const lock = JSON.parse(readFileSync(path.join(prepared, "package-lock.json"), "utf8"));
    assert.equal(lock.packages[""].version, "26.10.3002");
    assert.throws(() => prepareVersion({ ...day, date: "2026-10-29", tags }), /later than today/);
    assert.throws(() => prepareVersion({ ...day, date: "30/10/2026", tags }), /YYYY-MM-DD/);
    assert.throws(() => prepareVersion({ ...day, channel: "nightly", tags }), /beta or stable/);
  }
});

test("a failed tag push leaves no local tag behind to block the retry", () => {
  const { root, origin, clone } = fixture();
  const env = gitleaksEnv(root);
  versionCommit(clone, "26.10.3000");
  const plan = prepareTag({ cwd: clone, channel: "beta", commit: "HEAD" });
  // A remote that rejects every push.
  writeFileSync(path.join(origin, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  assert.throws(() => createTag(plan, env));
  assert.equal(run(clone, "tag", "--list", plan.name), "");
});

test("a tag another installation pushed first stands: same commit succeeds, another refuses", () => {
  const { root, origin, clone } = fixture();
  const env = gitleaksEnv(root);
  const date = "2026-10-30";
  // Another installation tags between our check and our push.
  const rivalTags = (name, commit) => {
    run(clone, "push", "--quiet", origin, `${commit}:refs/tags/${name}`);
  };
  const first = versionCommit(clone, "26.10.3000");
  const same = prepareTag({ cwd: clone, channel: "beta", commit: "HEAD" });
  rivalTags(same.name, first);
  assert.equal(createTag(same, env, { date }).commit, first);

  versionCommit(clone, "26.10.3001");
  const other = prepareTag({ cwd: clone, channel: "beta", commit: "HEAD" });
  rivalTags(other.name, first);
  assert.throws(
    () => createTag(other, env, { date }),
    new RegExp(
      `${other.name} already exists at ${first.slice(0, 9)}.*never moved or reused.*Prepare 26\\.10\\.3002 with vorteo-release\\.mjs prepare`,
    ),
  );
  assert.equal(run(clone, "tag", "--list", other.name), "");
  assert.equal(run(origin, "rev-parse", `refs/tags/${other.name}`), first);
});

test("required checks come from the checked-in main ruleset", () => {
  const mainRuleset = loadRulesets(process.cwd()).find((entry) => entry.target === "branch");
  assert.deepEqual(requiredChecks(mainRuleset), ["changes", "format", "lint", "typecheck", "scan"]);
  assert.equal(requiredCheckApp(mainRuleset), 15368);
  const required = ["changes", "format", "lint", "typecheck", "scan"];
  const done = (id, name, conclusion) => ({
    id,
    name,
    status: "completed",
    conclusion,
  });
  const summary = summarizeChecks(
    [
      done(1, "format", "failure"),
      done(2, "format", "success"),
      done(3, "lint", "skipped"),
      { id: 4, name: "scan", status: "in_progress", conclusion: null },
      done(5, "typecheck", "neutral"),
      done(6, "changes", "success"),
    ],
    required,
  );
  assert.deepEqual(summary, {
    passed: ["changes", "format"],
    skipped: ["lint"],
    pending: ["scan"],
    failed: ["typecheck (neutral)"],
  });
  // Skips count only for path-filtered jobs, and only when changes passed.
  const skippedScan = summarizeChecks(
    [done(1, "changes", "success"), done(2, "scan", "skipped")],
    ["scan"],
  );
  assert.deepEqual(skippedScan.failed, ["scan (skipped)"]);
  const withoutGate = summarizeChecks(
    [done(1, "changes", "failure"), done(2, "lint", "skipped")],
    ["lint"],
  );
  assert.deepEqual(withoutGate.failed, ["lint (skipped without changes)"]);
  assert.deepEqual(summarizeChecks([done(2, "lint", "skipped")], ["lint"]).pending, ["lint"]);
  assert.throws(() => requiredChecks({ rules: [] }), /no required checks/);
  assert.equal(parseGitHubRemote("https://github.com/AubreyF/paseo.git"), "AubreyF/paseo");
  assert.equal(parseGitHubRemote("git@github.com:AubreyF/vorteo.git"), "AubreyF/vorteo");
});

test("ruleset validation keeps merge commits, no bypass and release-* tags", () => {
  const file = path.join(".github", "rulesets", "main.json");
  const main = JSON.parse(readFileSync(file, "utf8"));
  const squash = structuredClone(main);
  squash.rules.find((rule) => rule.type === "pull_request").parameters.allowed_merge_methods = [
    "squash",
  ];
  assert.throws(() => validateRuleset(squash, "main.json"), /merge commits only/);
  // main.json has no merge queue, so it must require up-to-date branches.
  assert.equal(
    main.rules.some((rule) => rule.type === "merge_queue"),
    false,
  );
  const stale = structuredClone(main);
  stale.rules.find(
    (rule) => rule.type === "required_status_checks",
  ).parameters.strict_required_status_checks_policy = false;
  assert.throws(() => validateRuleset(stale, "main.json"), /up-to-date branches/);
  const squashQueue = structuredClone(main);
  squashQueue.rules.push({ type: "merge_queue", parameters: { merge_method: "SQUASH" } });
  assert.throws(() => validateRuleset(squashQueue, "main.json"), /merge queue must merge/);
  assert.throws(
    () => validateRuleset({ ...main, bypass_actors: [{ actor_id: 1 }] }, "main.json"),
    /no bypass/,
  );
  const tags = {
    name: "Vorteo release tags",
    target: "tag",
    enforcement: "active",
    bypass_actors: [],
    conditions: { ref_name: { include: ["refs/tags/v*"], exclude: [] } },
    rules: [{ type: "update" }, { type: "deletion" }],
  };
  assert.throws(() => validateRuleset(tags, "tags.json"), /release-\*/);
});

test("ruleset sync creates missing rulesets and ignores fields GitHub adds", () => {
  const desired = loadRulesets(process.cwd());
  assert.deepEqual(
    planSync(desired, []).map((step) => step.action),
    desired.map(() => "create"),
  );
  const applied = desired.map((ruleset, index) => ({
    ...structuredClone(ruleset),
    id: index + 1,
    source: "owner/vorteo",
    rules: ruleset.rules.map((rule) => ({
      ...rule,
      parameters: rule.parameters && {
        ...rule.parameters,
        required_reviewers: [],
      },
    })),
  }));
  assert.deepEqual(planSync(desired, applied), []);
  // GitHub may return rules in another order.
  applied[0].rules.reverse();
  assert.deepEqual(planSync(desired, applied), []);
  applied[0].enforcement = "disabled";
  assert.deepEqual(planSync(desired, applied), [{ action: "update", id: 1, ruleset: desired[0] }]);
  assert.equal(contains({ a: 1, b: 2 }, { a: 1 }), true);
  assert.equal(contains([1, 2], [1]), false);
});

function workflows() {
  const directory = path.join(".github", "workflows");
  return readdirSync(directory)
    .filter((file) => /\.ya?ml$/.test(file))
    .map((file) => {
      const source = readFileSync(path.join(directory, file), "utf8");
      return { file, source, events: parseTriggers(source) };
    });
}

// secret-scan.yml runs on every push, tags included; it only reads the repository. ci.yml
// runs the heavy test suites on release-* tags; it tests and publishes nothing.
const HARMLESS_ON_TAGS = new Set(["secret-scan.yml", "ci.yml"]);

test("release tags start no upstream workflow; GitHub Releases start only guarded jobs", () => {
  const all = workflows();
  // The first proposed prefix matched v*; keep proving the parser sees that.
  const vorteo = all.filter((workflow) => startsOnTag(workflow.events, "vorteo-922"));
  assert.ok(vorteo.some((workflow) => workflow.file === "android-apk-release.yml"));
  assert.ok(vorteo.some((workflow) => workflow.file === "desktop-release.yml"));
  for (const tag of [tagName("beta", "26.10.3001"), tagName("stable", "26.10.3001")]) {
    const started = all
      .filter((workflow) => startsOnTag(workflow.events, tag))
      .map((workflow) => workflow.file);
    assert.deepEqual(
      started.filter((file) => !HARMLESS_ON_TAGS.has(file)),
      [],
      `${tag} starts ${started.join(", ")}`,
    );
  }
  for (const workflow of all.filter((entry) => "release" in entry.events)) {
    for (const job of jobGuards(workflow.source)) {
      assert.ok(job.upstreamOnly, `${workflow.file} job ${job.name} runs on GitHub Releases here`);
    }
  }
});

test("the trigger parser reads the workflow shapes GitHub accepts", () => {
  const triggers = (on) => parseTriggers(`name: x\n${on}\njobs:\n  a:\n    runs-on: x\n`);
  assert.equal(startsOnTag(triggers("on: push"), "release-1"), true);
  assert.equal(startsOnTag(triggers("on: [push, pull_request]"), "release-1"), true);
  assert.equal(startsOnTag(triggers("on:\n  create:"), "release-1"), true);
  assert.equal(startsOnTag(triggers("on:\n  push:\n    paths: [a]"), "release-1"), true);
  assert.equal(startsOnTag(triggers("on:\n  push:\n    branches: [main]"), "release-1"), false);
  assert.equal(
    startsOnTag(triggers("on:\n  push:\n    tags-ignore:\n      - 'release-*'"), "release-1"),
    false,
  );
  const commented = triggers(
    'on:\n  push:\n    tags:\n      - "v*" # desktop\n\n      # app\n      - "rel*"\n  workflow_dispatch:',
  );
  assert.equal(startsOnTag(commented, "release-1"), true);
  assert.equal(startsOnTag(triggers("on:\n  push:\n    tags: [v*, 'x*']"), "x1"), true);
  assert.equal(startsOnTag(triggers('on:\n  push:\n    tags: "v*"'), "vorteo-1"), true);
  assert.equal(startsOnTag(triggers("on:\n  schedule:\n    - cron: '0 0 * * *'"), "v1"), false);
  assert.ok("release" in triggers("on: release"));
  assert.ok(matchesFilters(["release-[0-9]*"], "release-922"));
  assert.ok(!matchesFilters(["release-[0-9]*"], "release-x"));
  assert.ok(matchesFilters(["v1+"], "v111"));
  assert.ok(matchesFilters(["v*", "!v*-beta.*"], "v1.0"));
  assert.ok(!matchesFilters(["v*", "!v*-beta.*"], "v1-beta.2"));
  assert.ok(!matchesFilters(["a/*"], "a/b/c"));
  assert.ok(matchesFilters(["a/**"], "a/b/c"));
  const guards = jobGuards(
    "jobs:\n  ok:\n    if: github.repository == 'getpaseo/paseo'\n  bad:\n    steps:\n      - if: github.repository == 'getpaseo/paseo'\n",
  );
  assert.deepEqual(guards, [
    { name: "ok", upstreamOnly: true },
    { name: "bad", upstreamOnly: false },
  ]);
  assert.throws(() => triggers("on:\n  push:\n    tags: {a: b}"), /Unsupported/);
  assert.equal(
    startsOnTag(triggers("on:\n  workflow_run:\n    workflows: [x]"), "release-1"),
    true,
  );
  assert.deepEqual(
    jobGuards("jobs:\n  loose:\n    if: github.repository == 'getpaseo/paseo' || true\n"),
    [{ name: "loose", upstreamOnly: false }],
  );
  assert.ok(
    requiresUpstream(
      "${{ github.repository == 'getpaseo/paseo' && (github.event_name != 'release' || x) }}",
    ),
  );
  assert.ok(!requiresUpstream("github.repository == 'getpaseo/paseo' && a || b"));
});

test("public release notes require an executive summary instead of concatenated engineering entries", () => {
  const summary =
    "**A simpler first installation.** Ready accounts receive starter profiles.\n\n### Features\n\n- Create a workspace immediately.\n\n### Fixes\n\n- Recognize native authentication.";
  assert.equal(curatedReleaseNotes(summary), `${summary}\n`);
  for (const header of ["(AI Generated)", "(AI Generated)."]) {
    for (const newline of ["\n", "\r\n"]) {
      assert.equal(
        curatedReleaseNotes(`${header}${newline}${newline}${summary}`),
        curatedReleaseNotes(summary),
      );
    }
  }
  assert.equal(
    curatedReleaseNotes(`(AI Generated).\n\n(AI Generated)\r\n\r\n${summary}`),
    curatedReleaseNotes(summary),
  );
  for (const prefix of [
    "(AI Generated) prose\n\n",
    "(AI Generated).extra\n\n",
    "(ai generated)\n\n",
    " (AI Generated)\n\n",
    "\uFEFF(AI Generated).\n\n",
    "(AI Generated) \n\n",
    "(AI Generated).\n",
    "(AI Generated)\n \n",
    "Quoted later:\n\n(AI Generated).\n\n",
  ]) {
    const notes = `${prefix}${summary}`;
    assert.throws(() => curatedReleaseNotes(notes), /Remove attribution/);
  }
  const prose = `The text (AI Generated) appears in an example.\n\n${summary}`;
  assert.equal(curatedReleaseNotes(prose), `${prose}\n`);
  for (const notes of [
    undefined,
    "",
    "## 26.11.103 - 2026-11-01\n\n- Internal entry",
    "Summary.\n\n   ## Unreleased - 2026-11-01\n\n- Internal entry",
    "Summary.\n\n## Unreleased - 2026-11-01\n\n- Internal entry",
    "- An ungrouped log",
  ])
    assert.throws(() => curatedReleaseNotes(notes), /release|Release/);
});

test("new releases upload install.sh, install-node.sh, and compat install-worker.sh from the tagged commit", () => {
  const { clone } = fixture();
  writeFileSync(path.join(clone, "install.sh"), "#!/usr/bin/env bash\necho host\n");
  mkdirSync(path.join(clone, "scripts", "vorteo-node"), { recursive: true });
  writeFileSync(
    path.join(clone, "scripts", "vorteo-node", "install-node.sh"),
    "#!/usr/bin/env bash\necho node\n",
  );
  run(clone, "add", "install.sh", "scripts/vorteo-node/install-node.sh");
  run(clone, "commit", "-m", "Add installer scripts");
  const commit = run(clone, "rev-parse", "HEAD");

  const calls = [];
  createRelease(
    { root: clone, commit, channel: "stable", version: "26.12.1500", name: "release-26.12.1500" },
    {
      repository: "example/project",
      notes: "Ready.\n\n### Features\n\n- Installers included.",
      gh: (args, options) => {
        calls.push({ args, options });
        return args[0] === "api" ? "[]" : "";
      },
    },
  );
  assert.equal(calls.length, 2);
  const createArgs = calls[1].args;
  assert.deepEqual(createArgs.slice(0, 3), ["release", "create", "release-26.12.1500"]);
  const uploadedNames = createArgs
    .filter(
      (arg) =>
        arg.endsWith("/install.sh") ||
        arg.endsWith("/install-node.sh") ||
        arg.endsWith("/install-worker.sh"),
    )
    .map((arg) => path.basename(arg));
  assert.deepEqual(uploadedNames, ["install.sh", "install-node.sh", "install-worker.sh"]);
});

test("stable promotion reuses the beta page and preserves its assets and immutable tags", () => {
  const calls = [];
  createRelease(
    { channel: "stable", version: "26.11.200", name: "release-26.11.200" },
    {
      repository: "example/project",
      notes: "A ready installation.\n\n### Improvements\n\n- Start working.",
      gh: (args, options) => {
        calls.push({ args, options });
        return args[0] === "api" ? JSON.stringify([[{ tag_name: "release-26.11.200-beta" }]]) : "";
      },
    },
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].args.slice(0, 3), ["release", "edit", "release-26.11.200-beta"]);
  assert.ok(calls[1].args.includes("--prerelease=false"));
  assert.ok(calls[1].args.includes("--latest=true"));
  assert.ok(!calls[1].options.input.includes("AI Generated"));
});

test("a stable version cannot acquire another beta release page", () => {
  assert.throws(
    () =>
      createRelease(
        { channel: "beta", version: "26.11.200" },
        {
          repository: "example/project",
          notes: "Ready.\n\n### Fixes\n\n- Works.",
          gh: () => JSON.stringify([[{ tag_name: "release-26.11.200" }]]),
        },
      ),
    /already stable/,
  );
});

test("existing duplicate pages require asset reconciliation before any mutation", () => {
  const calls = [];
  assert.throws(
    () =>
      createRelease(
        { channel: "stable", version: "26.11.200" },
        {
          repository: "example/project",
          notes: "Ready.\n\n### Fixes\n\n- Works.",
          gh: (args) => {
            calls.push(args);
            return JSON.stringify([
              [{ tag_name: "release-26.11.200" }, { tag_name: "release-26.11.200-beta" }],
            ]);
          },
        },
      ),
    /preserve every asset/,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "api");
});

test("beta rechecks newer preparations before creating any tag", () => {
  const { root, origin, clone } = fixture();
  const commit = versionCommit(clone, "26.10.3000");
  const args = { cwd: clone, channel: "beta", commit };
  const plan = prepareTag(args);
  const newer = versionCommit(clone, "26.10.3001");
  for (const attempt of [() => prepareTag(args), () => createTag(plan, gitleaksEnv(root))]) {
    assert.throws(attempt, new RegExp(`26.10.3001.*${newer.slice(0, 9)}.*origin/main.*superseded`));
  }
  for (const repo of [clone, origin]) assert.equal(run(repo, "tag", "--list", plan.name), "");
});

test("direct and synthetic acceptance bind to the prepared tree through promotion", () => {
  const { root, clone } = fixture();
  const commit = versionCommit(clone, "26.10.3000");
  const unrelated = versionCommit(clone, "26.10.3000", { label: "Unreleased" });
  for (const channel of ["beta", "stable"]) {
    const args = { cwd: clone, channel, commit };
    const plan = prepareTag(args);
    const effectiveCommit =
      channel === "beta"
        ? commit
        : run(clone, "commit-tree", plan.tree, "-p", commit, "-m", "integration");
    const receipt = createAcceptanceReceipt(plan, {
      preparedBy: { installation: "Builds", repository: "example/project", branch: "main", pr: 1 },
      acceptedBy: {
        installation: "Lab",
        effectiveCommit,
        reviewedCommit: commit,
        acceptedAt: "2026-12-09T01:00:00Z",
      },
      evidence: [{ kind: "smoke", summary: "Upgrade completed" }],
    });
    for (const [field, value] of [
      ["extra", 1],
      ["preparedBy.extra", 1],
      ["acceptedBy.extra", 1],
      ["preparedBy.branch", "other"],
      ["evidence", [{ ...receipt.evidence[0], extra: 1 }]],
      ["acceptedBy.effectiveCommit", plan.tree],
      ["commit", unrelated],
      ["tree", unrelated],
      ["acceptedBy.reviewedCommit", unrelated],
      ["channel", "nightly"],
      ["releaseVersion", "26.10.3001"],
      ["acceptedBy.installation", ""],
      ["preparedBy.installation", ""],
      ["evidence", []],
      ["acceptedBy.effectiveCommit", unrelated],
      ["acceptedBy.acceptedAt", "yesterday"],
    ]) {
      const invalid = structuredClone(receipt);
      const keys = field.split(".");
      (keys.length === 2 ? invalid[keys[0]] : invalid)[keys.at(-1)] = value;
      assert.throws(() => verifyAcceptanceReceipt(plan, invalid), ReleaseRefusal);
    }
    const file = path.join(root, "receipt.json");
    writeFileSync(file, "{");
    assert.throws(() => prepareTag({ ...args, acceptanceReceipt: file }), ReleaseRefusal);
    writeFileSync(file, JSON.stringify(receipt));
    const verifyCli = (...extra) =>
      execFileSync(
        process.execPath,
        [
          path.resolve("scripts/vorteo-release.mjs"),
          "receipt",
          "--channel",
          channel,
          "--commit",
          commit,
          "--acceptance-receipt",
          file,
          ...extra,
        ],
        { cwd: clone, encoding: "utf8", stdio: "pipe" },
      );
    assert.deepEqual(JSON.parse(verifyCli()), receipt);
    assert.throws(() => verifyCli("--branch", "other"), /preparedBy\.branch/);
    const verified = prepareTag({ ...args, acceptanceReceipt: file });
    verified.acceptanceReceipt.tree = unrelated;
    assert.throws(() => createTag(verified, gitleaksEnv(root)), ReleaseRefusal);
    assert.equal(
      createTag(prepareTag({ ...args, acceptanceReceipt: file }), gitleaksEnv(root)).commit,
      commit,
    );
    if (channel === "beta") versionCommit(clone, "26.10.3001");
  }
});

test("beta refuses an indeterminate remote release version", () => {
  const { root, clone } = fixture();
  const commit = versionCommit(clone, "26.10.3000");
  const args = { cwd: clone, channel: "beta", commit };
  const plan = prepareTag(args);
  for (const manifest of ['{"version":["26.10.3000"]}', '{"version":"nightly"}', "{}", "{", null]) {
    if (manifest === null) rmSync(path.join(clone, "package.json"));
    else writeFileSync(path.join(clone, "package.json"), manifest);
    run(clone, "commit", "-am", "Invalid branch manifest");
    run(clone, "push", "origin", "HEAD:main");
    assert.throws(() => prepareTag(args), ReleaseRefusal);
    assert.throws(() => createTag(plan, gitleaksEnv(root)), ReleaseRefusal);
  }
});

test("tagging checks effective commits acquired by its final fetch", () => {
  const { root, origin, clone } = fixture();
  const commit = versionCommit(clone, "26.10.3000");
  const tagger = path.join(root, "tagger");
  run(root, "clone", origin, tagger);
  const effectiveCommit = versionCommit(clone, "26.10.3000", { push: false, label: "Unreleased" });
  const args = { cwd: tagger, channel: "beta", commit };
  const receipt = createAcceptanceReceipt(prepareTag(args), {
    preparedBy: { installation: "Builds", repository: "example/project", branch: "main" },
    acceptedBy: {
      installation: "Lab",
      reviewedCommit: commit,
      effectiveCommit,
      acceptedAt: "2026-12-09T01:00:00Z",
    },
    evidence: [{ kind: "smoke", summary: "Upgrade completed" }],
  });
  const plan = prepareTag({ ...args, acceptanceReceipt: receipt });
  run(clone, "push", "origin", "HEAD:main");
  assert.throws(() => createTag(plan, gitleaksEnv(root)), /effectiveCommit tree/);
  for (const repo of [tagger, origin]) assert.equal(run(repo, "tag", "--list", plan.name), "");
});
