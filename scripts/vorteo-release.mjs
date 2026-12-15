#!/usr/bin/env node
// Vorteo releases (docs/release.md, "Vorteo releases"). Versions are calendar versions
// (scripts/vorteo-version.mjs): beta is release-<version>-beta and stable is
// release-<version>, where <version> is the tagged commit's package.json version, such as
// release-26.10.3001-beta. The release- prefix matches none of upstream Paseo's release
// triggers, which use glob patterns such as v*, android-v* and app-v*; vorteo-* would match v*.
//
//   prepare --channel beta|stable [--date YYYY-MM-DD]
//          Sets the next calendar version in every manifest and folds every change fragment
//          into its changelog entry and the inventory. Commit it on the channel's release
//          branch, install it, then tag it.
//   list   [--channel beta|stable]                 Tags on the remote, newest first.
//   latest --channel beta|stable [--installed <version>]
//          Newest tag an installation on that channel should offer, or null. Beta also
//          offers stable. Legacy 0.11.0-beta.3.vorteo.<n> versions are older than any tag.
//   tag    --channel beta|stable --commit <ref> --upgrade-from <installed-shas> [--release --notes-file <path>] [--dry-run]
//          Tags a prepared commit on the channel's release branch. Stable needs a beta tag
//          on the same commit. Tags are permanent: never move, delete or reuse one.
//
// Common options: --remote origin, --branch <release branch>, --repo owner/name.
// Exit status 0 means done (or ready, for a dry run); 1 means refused.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { findGitleaks, git, isAncestor, parseArgs, repositoryRoot } from "./lib/delivery-git.mjs";
import { resolveRepository, runGh } from "./lib/github.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { assertReleaseTagger } from "./lib/builds-guard.mjs";
import {
  FRAGMENT_DIRECTORY,
  FragmentError,
  foldFragments,
  insertChangelogEntry,
  insertMaintenanceReviews,
  isFragmentPath,
  parseFragment,
} from "./lib/change-fragments.mjs";
import {
  CHANNELS,
  UNRELEASED,
  VersionError,
  changelogEntries,
  compareTags,
  compareVersions,
  isVersion,
  legacyCounter,
  nextVersion,
  parseTag,
  synchronizedManifests,
  tagName,
} from "./vorteo-version.mjs";

export class ReleaseRefusal extends Error {}

export { CHANNELS, tagName };

/**
 * The branch each channel releases from. Separate `beta` and `production` branches are
 * planned; until they exist both channels release from main. Change only this map then.
 */
export const RELEASE_BRANCHES = { beta: "main", stable: "main" };

const CHANGELOG = "VORTEO_CHANGELOG.md";
const INVENTORY = path.join("docs", "vorteo-customizations.md");

function assertChannel(channel) {
  if (!CHANNELS.includes(channel)) throw new ReleaseRefusal("Channel must be beta or stable.");
}

/** An installed version: a calendar version, a legacy counter version, or none. */
export function parseInstalled(value) {
  if (value === undefined || value === null || value === "") return null;
  const text = String(value).trim();
  if (legacyCounter(text) === null && !isVersion(text)) {
    throw new ReleaseRefusal(`${text} is not an installed Vorteo version.`);
  }
  return text;
}

/** Release tags from `git ls-remote --tags` output, using the peeled commit of annotated tags. */
export function parseRemoteTags(output) {
  const commits = new Map();
  for (const line of output.split("\n")) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (!ref?.startsWith("refs/tags/")) continue;
    const peeled = ref.endsWith("^{}");
    const name = ref.slice("refs/tags/".length).replace(/\^\{\}$/, "");
    if (!parseTag(name)) continue;
    if (peeled || !commits.has(name)) commits.set(name, sha);
  }
  return [...commits]
    .map(([name, commit]) => Object.assign(parseTag(name), { commit }))
    .sort(compareTags);
}

/** Tags an installation on `channel` may install: stable only, or beta plus stable. */
export function channelTags(tags, channel) {
  assertChannel(channel);
  return tags.filter((tag) => channel === "beta" || tag.channel === "stable");
}

/** The newest tag above the installed version, or null when the installation is current. */
export function latestFor(tags, channel, installed = null) {
  return (
    channelTags(tags, channel).find(
      (tag) => installed === null || compareVersions(tag.version, installed) > 0,
    ) ?? null
  );
}

export function remoteTags(root, remote) {
  return parseRemoteTags(git(root, ["ls-remote", "--tags", remote, "refs/tags/release-*"]));
}

/**
 * Changelog entries of the release `version` and of every release since `after` (a
 * version, or null for the first release), newest first. Unreleased entries count toward
 * the release prepared above them; legacy counter entries belong to no release.
 */
export function releaseNotes(changelog, after, version, limit = 30) {
  const entries = changelogEntries(changelog).filter(
    ({ release }) =>
      release !== null &&
      isVersion(release) &&
      compareVersions(release, version) <= 0 &&
      (after === null || compareVersions(release, after) > 0),
  );
  const shown = entries.slice(0, limit).map((entry) => entry.text);
  if (entries.length > limit) {
    shown.push(`And ${entries.length - limit} earlier entries in VORTEO_CHANGELOG.md.`);
  }
  return shown.join("\n\n");
}

function todayFrom(date) {
  if (date === undefined) return undefined;
  const match = /^20(\d{2})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new ReleaseRefusal("--date must be YYYY-MM-DD.");
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

/**
 * Writes the next calendar version into every manifest and the lockfile. The version is
 * one build past every tag of either channel and the current manifest on the same day.
 */
export function prepareVersion({ cwd, channel, remote = "origin", date, tags }) {
  assertChannel(channel);
  const root = repositoryRoot(cwd);
  const current = JSON.parse(git(root, ["show", "HEAD:package.json"])).version;
  if (typeof current !== "string")
    throw new ReleaseRefusal("The manifest version must be a string.");
  const known = (tags ?? remoteTags(root, remote)).map((tag) => tag.version);
  let version;
  try {
    version = nextVersion([current, ...known], todayFrom(date));
  } catch (error) {
    if (error instanceof VersionError) throw new ReleaseRefusal(error.message);
    throw error;
  }
  // Read every fragment before writing anything, so an invalid one changes nothing.
  const fragments = trackedFragments(root);
  for (const [file, value] of synchronizedManifests(root, version)) {
    writeFileSync(path.join(root, file), `${JSON.stringify(value, null, 2)}\n`);
  }
  foldIntoNotes(root, version, date ?? localDate(), fragments);
  return {
    root,
    channel,
    version,
    previous: current,
    branch: RELEASE_BRANCHES[channel],
    fragments: fragments.map((fragment) => fragment.file),
  };
}

function localDate(now = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Committed change fragments, parsed from the working tree. */
function trackedFragments(root) {
  const files = git(root, ["ls-files", "--", FRAGMENT_DIRECTORY])
    .split("\n")
    .filter(isFragmentPath);
  try {
    return files.map((file) => parseFragment(file, readFileSync(path.join(root, file), "utf8")));
  } catch (error) {
    if (error instanceof FragmentError) throw new ReleaseRefusal(error.message);
    throw error;
  }
}

/**
 * Heads the changelog with the new version's entry holding every fragment's notes, adds
 * their maintenance reviews to the inventory, then deletes the fragments. Unreleased
 * entries already in the changelog stay below the new entry, so they join this release.
 */
function foldIntoNotes(root, version, date, fragments) {
  const folded = foldFragments(fragments);
  const changelog = path.join(root, CHANGELOG);
  writeFileSync(
    changelog,
    insertChangelogEntry(readFileSync(changelog, "utf8"), version, date, folded.changelog),
  );
  const inventory = path.join(root, INVENTORY);
  writeFileSync(
    inventory,
    insertMaintenanceReviews(readFileSync(inventory, "utf8"), folded.reviews),
  );
  for (const fragment of fragments) rmSync(path.join(root, fragment.file));
}

function isCalendarVersionString(value) {
  return typeof value === "string" && isVersion(value);
}

function checkBetaHead(root, remote, branch, head, version) {
  let headVersion;
  try {
    headVersion = JSON.parse(git(root, ["show", `${head}:package.json`]))?.version;
  } catch {
    throw new ReleaseRefusal(
      `Cannot read package.json at ${head.slice(0, 9)} on ${remote}/${branch}.`,
    );
  }
  if (!isCalendarVersionString(headVersion))
    throw new ReleaseRefusal(`No calendar version at ${head.slice(0, 9)} on ${remote}/${branch}.`);
  if (compareVersions(headVersion, version) > 0) {
    throw new ReleaseRefusal(
      `${headVersion} at ${head.slice(0, 9)} on ${remote}/${branch} superseded ${version}.`,
    );
  }
}

function receiptJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new ReleaseRefusal("Cannot read acceptance receipt JSON.");
  }
}

function validTime(value) {
  if (typeof value !== "string") return false;
  const match =
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
      value,
    );
  return (
    match &&
    Number.isFinite(Date.parse(value)) &&
    new Date(match[1]).toISOString().startsWith(match[1])
  );
}

function binding({ root, commit, channel }) {
  assertChannel(channel);
  const sha = git(root, ["rev-parse", "--verify", `${commit}^{commit}`]);
  const releaseVersion = JSON.parse(git(root, ["show", `${sha}:package.json`])).version;
  if (!isCalendarVersionString(releaseVersion))
    throw new ReleaseRefusal("Receipt needs a calendar release version.");
  return {
    version: 1,
    channel,
    releaseVersion,
    commit: sha,
    tree: git(root, ["rev-parse", `${sha}^{tree}`]),
  };
}

export function verifyAcceptanceReceipt(plan, input) {
  const receipt = typeof input === "string" ? receiptJson(input) : input;
  const expected = binding(plan);
  function requireField(ok, name) {
    if (!ok) throw new ReleaseRefusal(`Invalid acceptance receipt field: ${name}.`);
  }
  function checkKeys(object, allowed, field) {
    requireField(object && typeof object === "object" && !Array.isArray(object), field);
    for (const key of Object.keys(object)) requireField(allowed.includes(key), `${field}.${key}`);
  }
  checkKeys(receipt, [...Object.keys(expected), "preparedBy", "acceptedBy", "evidence"], "receipt");
  for (const [key, value] of Object.entries(expected)) requireField(receipt?.[key] === value, key);
  const { preparedBy, acceptedBy, evidence } = receipt;
  checkKeys(preparedBy, ["installation", "repository", "branch", "pr"], "preparedBy");
  checkKeys(
    acceptedBy,
    ["installation", "effectiveCommit", "reviewedCommit", "acceptedAt"],
    "acceptedBy",
  );
  if (plan.branch !== undefined)
    requireField(preparedBy.branch === plan.branch, "preparedBy.branch");
  const filled = (value) => typeof value === "string" && value.trim().length > 0;
  for (const key of ["installation", "repository", "branch"])
    requireField(filled(preparedBy?.[key]), `preparedBy.${key}`);
  requireField(
    preparedBy.pr === undefined || (Number.isSafeInteger(preparedBy.pr) && preparedBy.pr > 0),
    "preparedBy.pr",
  );
  requireField(filled(acceptedBy?.installation), "acceptedBy.installation");
  requireField(acceptedBy.reviewedCommit === expected.commit, "acceptedBy.reviewedCommit");
  requireField(validTime(acceptedBy.acceptedAt), "acceptedBy.acceptedAt");
  const effective = acceptedBy.effectiveCommit;
  requireField(
    typeof effective === "string" && /^[a-f0-9]{40}$/.test(effective),
    "acceptedBy.effectiveCommit",
  );
  requireField(Array.isArray(evidence) && evidence.length > 0, "evidence");
  for (const item of evidence) {
    checkKeys(item, ["kind", "summary", "ref"], "evidence");
    requireField(
      filled(item?.kind) && filled(item.summary) && (item.ref === undefined || filled(item.ref)),
      "evidence",
    );
  }
  // Batch mode distinguishes a missing object from a failed Git command.
  const type = execFileSync("git", ["cat-file", "--batch-check=%(objecttype)"], {
    cwd: plan.root,
    encoding: "utf8",
    input: effective + "\n",
  }).trim();
  if (type !== `${effective} missing`) {
    requireField(type === "commit", "acceptedBy.effectiveCommit object type");
    requireField(
      git(plan.root, ["rev-parse", `${effective}^{tree}`]) === expected.tree,
      "acceptedBy.effectiveCommit tree",
    );
  }
  return receipt;
}

export function createAcceptanceReceipt(plan, { preparedBy, acceptedBy, evidence }) {
  return verifyAcceptanceReceipt(plan, { ...binding(plan), preparedBy, acceptedBy, evidence });
}

// Earlier coordinators admit an upgrade only if its tree already contains the
// effective installed commit. A tag must remain usable by those coordinators.
function checkUpgradeSources(root, candidate, upgradeFrom, tags) {
  if (upgradeFrom === undefined) return;
  const previousChannels = CHANNELS.map((channel) => tags.find((tag) => tag.channel === channel))
    .filter(Boolean)
    .map((tag) => tag.commit);
  const sources = [...upgradeFrom.split(","), ...previousChannels];
  const tree = git(root, ["rev-parse", candidate + "^{tree}"]);
  for (const base of new Set(sources)) {
    if (
      !/^[a-f0-9]{40}$/.test(base) ||
      git(root, ["cat-file", "-t", base], { allowFailure: true }) !== "commit"
    ) {
      throw new ReleaseRefusal(
        "Supply a locally available installed commit SHA for each upgrade source.",
      );
    }
    if (isAncestor(root, base, candidate)) continue;
    const merged = git(root, ["merge-tree", "--write-tree", base, candidate], {
      allowFailure: true,
    });
    if (merged !== tree) {
      throw new ReleaseRefusal(
        `Release cannot preserve installed source ${base}. Integrate its changes before tagging.`,
      );
    }
  }
}

/** Checks a tag request against the release branch and existing tags without changing anything. */
export function prepareTag({
  cwd,
  channel,
  commit,
  remote = "origin",
  branch,
  acceptanceReceipt,
  upgradeFrom,
}) {
  assertChannel(channel);
  // A GitHub merge commit shares its head's version, so the commit is always explicit:
  // the one the installation actually installed.
  if (!commit) throw new ReleaseRefusal("Name the installed commit with --commit.");
  const releaseBranch = branch ?? RELEASE_BRANCHES[channel];
  const root = repositoryRoot(cwd);
  git(root, ["fetch", "--quiet", remote, releaseBranch]);
  const branchHead = git(root, ["rev-parse", "FETCH_HEAD"]);
  const sha = git(root, ["rev-parse", "--verify", `${commit}^{commit}`]);
  if (!isAncestor(root, sha, branchHead)) {
    throw new ReleaseRefusal(
      `${sha.slice(
        0,
        9,
      )} is not on ${remote}/${releaseBranch}. Release tags go only on merged commits.`,
    );
  }
  const version = JSON.parse(git(root, ["show", `${sha}:package.json`])).version;
  if (!isCalendarVersionString(version)) {
    throw new ReleaseRefusal(
      `${version} is not a calendar version. Run vorteo-release.mjs prepare and commit it first.`,
    );
  }
  // Commits after a release preparation keep its version; only the prepared state is that
  // release, so nothing may wait as Unreleased above its changelog entry.
  const [top] = changelogEntries(git(root, ["show", `${sha}:VORTEO_CHANGELOG.md`]));
  if (top?.label !== version) {
    throw new ReleaseRefusal(
      `${sha.slice(0, 9)} has ${
        top?.label === UNRELEASED ? "Unreleased changes" : "no changelog entry"
      } above ${version}. Prepare a new version for it.`,
    );
  }
  const name = tagName(channel, version);
  const tags = remoteTags(root, remote);
  if (tags.some((tag) => tag.name === name)) {
    throw new ReleaseRefusal(`${name} already exists. Tags are permanent; fix forward.`);
  }
  const newest = tags.find((tag) => tag.channel === channel);
  if (newest && compareVersions(newest.version, version) >= 0) {
    throw new ReleaseRefusal(
      `${newest.name} is already as new as ${version}; installations would never offer ${name}.`,
    );
  }
  if (channel === "stable") {
    const beta = tags.find((tag) => tag.name === tagName("beta", version));
    if (!beta || beta.commit !== sha) {
      throw new ReleaseRefusal(
        `Stable needs ${tagName("beta", version)} on ${sha.slice(
          0,
          9,
        )} first, so stable installs code that already ran as beta.`,
      );
    }
  }
  checkUpgradeSources(root, sha, upgradeFrom, tags);
  const previous = newest?.version ?? null;
  if (channel === "beta") checkBetaHead(root, remote, releaseBranch, branchHead, version);
  const plan = {
    root,
    remote,
    branch: releaseBranch,
    channel,
    commit: sha,
    tree: git(root, ["rev-parse", `${sha}^{tree}`]),
    version,
    name,
    previous,
  };
  if (acceptanceReceipt !== undefined)
    plan.acceptanceReceipt = verifyAcceptanceReceipt(plan, acceptanceReceipt);
  return plan;
}

/**
 * Creates and pushes an annotated tag, then proves the remote tag resolves to the commit.
 * When another installation tags the same name first, its tag stands: the same commit is
 * success, and a different commit refuses with the next version to prepare.
 */
export function createTag(plan, env = process.env, { date } = {}) {
  const gitleaks = findGitleaks(env);
  if (!gitleaks) throw new ReleaseRefusal("Gitleaks is needed for the pre-push secret scan.");
  if (plan.channel === "beta") {
    const branch = plan.branch ?? RELEASE_BRANCHES.beta;
    git(plan.root, ["fetch", "--no-tags", "--quiet", plan.remote, branch]);
    checkBetaHead(
      plan.root,
      plan.remote,
      branch,
      git(plan.root, ["rev-parse", "FETCH_HEAD"]),
      plan.version,
    );
  }
  if (plan.acceptanceReceipt !== undefined)
    verifyAcceptanceReceipt(
      { ...plan, branch: plan.branch ?? RELEASE_BRANCHES[plan.channel] },
      plan.acceptanceReceipt,
    );
  const label = `Vorteo ${plan.version} (${plan.channel})`;
  git(plan.root, ["tag", "--annotate", "--message", label, plan.name, plan.commit]);
  try {
    execFileSync("git", ["push", plan.remote, `refs/tags/${plan.name}`], {
      cwd: plan.root,
      env: {
        ...env,
        PATH: [path.dirname(gitleaks), env.PATH ?? ""].join(path.delimiter),
      },
      stdio: "inherit",
    });
  } catch (error) {
    // An unpushed local tag would block every retry.
    git(plan.root, ["tag", "--delete", plan.name], { allowFailure: true });
    const winner = pushCollision(plan, date);
    if (winner) return winner;
    throw error;
  }
  const pushed = remoteTags(plan.root, plan.remote).find((tag) => tag.name === plan.name);
  if (pushed?.commit !== plan.commit) {
    throw new ReleaseRefusal(
      `${plan.remote} reports ${plan.name} at ${pushed?.commit ?? "nothing"}.`,
    );
  }
  return pushed;
}

// After a refused push, the remote tag another installation created first, if it names this
// commit. Remote tags are permanent: never moved, deleted or reused.
function pushCollision(plan, date) {
  let tags;
  try {
    tags = remoteTags(plan.root, plan.remote);
  } catch {
    return null;
  }
  const existing = tags.find((tag) => tag.name === plan.name);
  if (!existing) return null;
  if (existing.commit === plan.commit) return existing;
  let next;
  try {
    next = nextVersion([plan.version, ...tags.map((tag) => tag.version)], todayFrom(date));
  } catch (error) {
    if (error instanceof VersionError) throw new ReleaseRefusal(error.message);
    throw error;
  }
  throw new ReleaseRefusal(
    `${plan.name} already exists at ${existing.commit.slice(
      0,
      9,
    )}; another installation tagged it first. Tags are permanent and never moved or reused. Prepare ${next} with vorteo-release.mjs prepare and tag that instead.`,
  );
}

/**
 * Writes the tagged commit's installer scripts (`install.sh`, `install-node.sh`, and compat
 * alias `install-worker.sh`) to a private temporary directory for upload, skipping any script
 * absent at that commit.
 */
function installerAssets(plan) {
  const specs = [
    { source: "install.sh", filename: "install.sh" },
    { source: "scripts/vorteo-node/install-node.sh", filename: "install-node.sh" },
    { source: "scripts/vorteo-node/install-node.sh", filename: "install-worker.sh" },
  ];
  let directory = null;
  const files = [];
  for (const { source, filename } of specs) {
    let script;
    try {
      script = git(plan.root, ["show", `${plan.commit}:${source}`]);
    } catch {
      continue;
    }
    if (!directory) directory = mkdtempSync(path.join(tmpdir(), "vorteo-release-"));
    const file = path.join(directory, filename);
    writeFileSync(file, script.endsWith("\n") ? script : `${script}\n`, {
      mode: 0o600,
    });
    files.push(file);
  }
  return files;
}

/**
 * Publishes a GitHub Release for the tag; beta releases are prereleases and never "latest".
 * The release carries `install.sh`, `install-node.sh`, and compat `install-worker.sh`, which
 * https://github.com/terran-labs/vorteo/releases/latest/download/<script> redirects to.
 */
export function curatedReleaseNotes(input) {
  if (typeof input !== "string" || !input.trim())
    throw new ReleaseRefusal("Publishing a release requires curated notes via --notes-file.");
  const notes = input.replace(/^(?:\(AI Generated\)\.?(?:\n\n|\r\n\r\n))+/, "").trim();
  const leadingAttribution = /^[\s\uFEFF]*\(AI Generated\)/i.test(notes);
  const standaloneAttribution = /^[ \t\uFEFF]*\(AI Generated\)\.?[ \t]*\r?$/im.test(notes);
  if (leadingAttribution || standaloneAttribution)
    throw new ReleaseRefusal(
      "Remove attribution from release notes, or use an exact leading (AI Generated) header followed by an empty line.",
    );
  if (
    /^[ \t]{0,3}#{1,6}\s+(?:Unreleased\b|(?:Vorteo\s+)?v?\d+(?:\.\d+){2}|20\d{2}-\d{2}-\d{2})/im.test(
      notes,
    )
  )
    throw new ReleaseRefusal(
      "Public release notes must summarize the release, without internal version, date or Unreleased headings.",
    );
  if (
    /^(?:#|[-*]\s)/.test(notes) ||
    !/^#{2,3}\s+(?:Features|Improvements|Fixes(?: and reliability)?|Upgrade notes|Install or upgrade|Known limitations|Follow-ups)\s*$/m.test(
      notes,
    )
  )
    throw new ReleaseRefusal(
      "Start release notes with an outcome summary, followed by relevant Features, Improvements or Fixes sections.",
    );
  return `${notes}\n`;
}

export function createRelease(plan, { gh = runGh, repository, notes: input } = {}) {
  const notes = curatedReleaseNotes(input);
  // Keep one public page per calendar version. Promotion preserves assets and tags.
  const releases = JSON.parse(
    gh(["api", `repos/${repository}/releases`, "--paginate", "--slurp"]),
  ).flat();
  const stable = releases.find((release) => release.tag_name === tagName("stable", plan.version));
  const beta = releases.find((release) => release.tag_name === tagName("beta", plan.version));
  if (stable && beta) {
    throw new ReleaseRefusal(
      "Duplicate release pages already exist. Compare and preserve every asset before removing the beta page; keep both tags.",
    );
  }
  if (plan.channel === "beta" && stable) {
    throw new ReleaseRefusal(
      "This version is already stable; do not publish a duplicate beta release.",
    );
  }
  const existing = stable ?? beta;
  if (existing) {
    gh(
      [
        "release",
        "edit",
        existing.tag_name,
        "-R",
        repository,
        "--tag",
        plan.name,
        "--title",
        `Vorteo ${plan.version}`,
        `--prerelease=${plan.channel === "beta"}`,
        `--latest=${plan.channel === "stable"}`,
        "--notes-file",
        "-",
      ],
      { input: notes },
    );

    return;
  }
  const channelFlags = plan.channel === "beta" ? ["--prerelease", "--latest=false"] : ["--latest"];
  const assets = installerAssets(plan);
  gh(
    [
      "release",
      "create",
      plan.name,
      ...assets,
      "-R",
      repository,
      "--verify-tag",
      "--title",
      `Vorteo ${plan.version}`,
      "--notes-file",
      "-",
      ...channelFlags,
    ],
    { input: notes },
  );
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest, {
    flags: ["release", "dry-run"],
    options: [
      "channel",
      "installed",
      "upgrade-from",
      "commit",
      "remote",
      "branch",
      "repo",
      "date",
      "notes-file",
      "acceptance-receipt",
      "metadata",
    ],
  });
  const remote = args.remote ?? "origin";
  const root = repositoryRoot(process.cwd());
  if (command === "list") {
    const tags = remoteTags(root, remote);
    for (const tag of args.channel ? tags.filter((t) => t.channel === args.channel) : tags) {
      console.log(`${tag.name}\t${tag.commit}`);
    }
    return;
  }
  if (command === "latest") {
    const tag = latestFor(remoteTags(root, remote), args.channel, parseInstalled(args.installed));
    console.log(JSON.stringify(tag));
    return;
  }
  if (command === "prepare") {
    const prepared = prepareVersion({
      cwd: root,
      channel: args.channel,
      remote,
      date: args.date,
    });
    console.log(`Prepared ${prepared.version} (was ${prepared.previous}).`);
    console.log(
      `Folded ${prepared.fragments.length} change fragment(s) into the "## ${prepared.version}" entry of ${CHANGELOG} and the inventory's maintenance reviews, and deleted them.`,
    );
    console.log(
      `Review both, add the release's own notes and review line, stage the manifests, both files and ${FRAGMENT_DIRECTORY}/ (git add -A ${FRAGMENT_DIRECTORY}), commit, and merge to ${prepared.branch}.`,
    );
    return;
  }
  if (command === "receipt") {
    if (!args.commit || Boolean(args.metadata) === Boolean(args["acceptance-receipt"]))
      throw new ReleaseRefusal("Supply --commit and one of --metadata or --acceptance-receipt.");
    const plan = {
      root,
      commit: args.commit,
      channel: args.channel,
      branch: args.branch ?? RELEASE_BRANCHES[args.channel],
    };
    const receipt = args.metadata
      ? createAcceptanceReceipt(plan, receiptJson(args.metadata))
      : verifyAcceptanceReceipt(plan, args["acceptance-receipt"]);
    console.log(JSON.stringify(receipt, null, 2));
    return;
  }
  if (command !== "tag") {
    throw new ReleaseRefusal("Usage: vorteo-release.mjs prepare|list|latest|tag …");
  }
  if (!args["upgrade-from"])
    throw new ReleaseRefusal(
      "Tagging requires --upgrade-from with the effective source commits recorded before installation.",
    );
  let notes;
  if (args.release) {
    if (!args["notes-file"])
      throw new ReleaseRefusal("Publishing a release requires curated notes via --notes-file.");
    notes = curatedReleaseNotes(readFileSync(args["notes-file"], "utf8"));
  }
  const plan = prepareTag({
    cwd: root,
    channel: args.channel,
    commit: args.commit,
    remote,
    branch: args.branch,
    acceptanceReceipt: args["acceptance-receipt"],
    upgradeFrom: args["upgrade-from"],
  });
  console.log(`${plan.name} -> ${plan.commit} (${plan.version})`);
  if (args["dry-run"]) {
    console.log(
      "Dry run: the commit is prepared and on its release branch, the tag is new and the channel rules hold.",
    );
    return;
  }
  assertReleaseTagger("Creating release tags");
  createTag(plan, process.env, { date: args.date });
  console.log(`Verified: ${remote} has ${plan.name} at ${plan.commit}.`);
  if (args.release) {
    const repository = resolveRepository({ root, remote, explicit: args.repo });
    createRelease(plan, { repository, notes });
    console.log(`Published the GitHub Release for ${plan.name} on ${repository}.`);
  }
}

if (isMainModule(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
