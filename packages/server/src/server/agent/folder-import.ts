import { randomUUID } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import type {
  AgentImportHostSourceAccount,
  AgentImportHostSourceConversation,
  AgentImportHostSourceDestination,
  AgentImportHostSourceProject,
  AgentImportHostSourceResult,
} from "@getpaseo/protocol/messages";
import type { AgentManager } from "./agent-manager.js";
import {
  checkClaudeConversation,
  copyClaudeConversation,
  removeUncreatedCopy,
} from "./host-source/claude-folder-copier.js";
import {
  listClaudeFolder,
  type ListedConversation,
  type ListedStatus,
} from "./host-source/claude-folder-reader.js";
import {
  sameIdentity,
  searchedFolder,
  type FileIdentity,
  type SearchedFolder,
} from "./host-source/verified-file.js";
import {
  labelWorkingFolderText,
  WorkingFolderChecker,
} from "./host-source/working-folder-check.js";
import {
  collectExistingThreads,
  isPlannedProject,
  runOneImportBatch,
  toPlacementPayload,
  type ConversationImportDeps,
  type ExistingThread,
} from "./import-conversations.js";
import { holdsProviderSession, importProviderSession } from "./import-sessions.js";
import type { ImportPlacement } from "../session/workspace-provisioning/workspace-provisioning-service.js";
import { createRealpathAwarePathMatcher } from "../../utils/path.js";

/**
 * Bringing in Claude Code conversations from a folder the owner named on the Host, such as a
 * copy of another computer's `projects` folder.
 *
 * - The folder is only read, through the hardened reader and copier in `host-source/`.
 * - A conversation's project folder is the other computer's path: a label, never opened here.
 *   Every project goes only where the owner says, on the account he names.
 * - Each chosen conversation is copied into that account's own folder and brought in through
 *   `importProviderSession`, the same path every import takes, held in Always Ask.
 * - Nothing runs a turn or sends text to any provider. A re-run adds nothing.
 */

/** A listing names its files by device and inode; it is used for at most this long. */
export const FOLDER_LISTING_MAX_AGE_MS = 15 * 60 * 1000;
/** The asking mode a held Claude thread keeps: Always Ask. */
export const HELD_CLAUDE_MODE = "default";
/**
 * Claude Code versions whose stored records were measured on resume (Amendment 1, E1 and E5 on
 * 8 December). Chats from other versions are listed with a warning, not refused: the hold is
 * the protection.
 */
export const MEASURED_CLAUDE_CODE_VERSIONS: ReadonlySet<string> = new Set(["2.1.246", "2.1.330"]);
/** Files beside the conversations noticed by name only, never opened. */
const SIGN_IN_FILE_NAMES = [
  "auth.json",
  ".credentials.json",
  "settings.json",
  "settings.local.json",
  "config.toml",
  ".claude.json",
  "history.jsonl",
];
const LONGEST_FOLDER_BYTES = 1024;

export interface FolderImportAccount {
  providerId: string;
  label: string;
  /** The account's own Claude Code folder, where a copy is placed. */
  home: string;
}

export interface FolderImportDeps extends Omit<ConversationImportDeps, "agentManager"> {
  agentManager: Pick<
    AgentManager,
    | "archiveSnapshot"
    | "closeAgent"
    | "getAgent"
    | "getTimeline"
    | "importProviderSession"
    | "listAgents"
    | "notifyAgentState"
    | "unarchiveSnapshot"
  > &
    ConversationImportDeps["agentManager"];
  /** The daemon user's real home folder, from the user database. A named folder lies inside it. */
  home: string;
  /** Vorteo's own folders: the installation and its state. Never read from or brought into. */
  protectedFolders: () => Promise<string[]>;
  /**
   * The Projects folder and its aliases. A named folder may not lie in them, but a
   * destination may: projects live there.
   */
  projectsFolders?: () => Promise<string[]>;
  /** The Claude accounts that can continue a conversation. Their folders are protected too. */
  claudeAccounts: () => Promise<FolderImportAccount[]>;
  limits?: { largestBytes?: number };
  /** Why the installation cannot take a folder import now, checked again when a run starts. */
  installationRefusal?: () => Promise<FolderInstallationRefusal | null>;
}

/** An installation that cannot take a folder import. */
export type FolderInstallationRefusal = "installation_unknown" | "dev_container_present";

export type FolderPlaceRefusal =
  | "not_absolute"
  | "not_found"
  | "protected_folder"
  | "outside_home"
  | "link"
  | "no_projects_folder"
  | "not_owned"
  | "writable_by_others";

/** What a find hands back, and what the import refers to by `listingId`. */
export interface FolderListing {
  listingId: string;
  createdAt: number;
  conversations: AgentImportHostSourceConversation[];
  projects: AgentImportHostSourceProject[];
  accounts: AgentImportHostSourceAccount[];
  skipped: Record<string, number>;
  notShown: number;
  stopped: string | null;
  signInFiles: boolean;
  /** Kept in the daemon only: the searched folder and each file's identity. */
  source: {
    projects: SearchedFolder;
    place: string;
    listed: Map<string, ListedConversation>;
  };
}

export interface FolderImportResult {
  dryRun: boolean;
  items: AgentImportHostSourceResult[];
  code: string | null;
}

export interface FolderImportRequest {
  dryRun?: boolean;
  conversationIds: string[];
  destinations: AgentImportHostSourceDestination[];
  settings?: "account_default" | "own";
}

export interface FolderImportHooks {
  onItem?: (item: AgentImportHostSourceResult, completed: number, total: number) => void;
}

const BATCH_LIMIT = 2000;

// ---------------------------------------------------------------------------------------------
// The place

interface ResolvedPlace {
  real: string;
  projects: SearchedFolder;
  signInFiles: boolean;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

async function lstatOrNull(target: string) {
  try {
    return await lstat(target, { bigint: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return null;
    throw error;
  }
}

/** Each component of a real path, from `/` down, by device and inode. */
async function identityChain(real: string): Promise<FileIdentity[]> {
  const chain: FileIdentity[] = [];
  let current = path.parse(real).root;
  const names = real.slice(current.length).split(path.sep).filter(Boolean);
  for (const name of ["", ...names]) {
    current = name ? path.join(current, name) : current;
    const stats = await lstat(current, { bigint: true });
    chain.push({ dev: stats.dev, ino: stats.ino });
  }
  return chain;
}

/** Each existing folder's real path. Missing ones drop. */
async function realFolders(folders: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  for (const folder of folders) {
    const real = await realpath(folder).catch(() => null);
    if (real) found.push(real);
  }
  return found;
}

/** Vorteo's own state and every account's folder, by identity: never read from or brought into. */
async function protectedChains(deps: FolderImportDeps): Promise<FileIdentity[][]> {
  const accounts = await deps.claudeAccounts();
  const folders = [...(await deps.protectedFolders()), ...accounts.map((account) => account.home)];
  return Promise.all((await realFolders(folders)).map((real) => identityChain(real)));
}

/** Whether a folder, by its chain, equals, holds or lies inside any protected folder. */
function touchesProtected(chain: FileIdentity[], protectedFolders: FileIdentity[][]): boolean {
  const self = chain.at(-1)!;
  return protectedFolders.some((other) => {
    const top = other.at(-1)!;
    // Inside or equal: the protected folder is one of its own components.
    if (chain.some((identity) => sameIdentity(identity, top))) return true;
    // Holds it: the folder is one of the protected folder's components.
    return other.some((identity) => sameIdentity(identity, self));
  });
}

function strictlyInside(real: string, root: string): boolean {
  const relative = path.relative(root, real);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function placeTextAllowed(text: string): boolean {
  return (
    path.isAbsolute(text) &&
    !text.includes("\0") &&
    Buffer.byteLength(text, "utf8") <= LONGEST_FOLDER_BYTES
  );
}

/** The named folder resolved once, or null when it is not a readable folder. */
async function realFolderOrNull(text: string): Promise<string | null> {
  let real: string;
  try {
    real = await realpath(text);
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES") return null;
    throw error;
  }
  return (await lstat(real, { bigint: true })).isDirectory() ? real : null;
}

/** Whether the folder equals, holds or lies in Vorteo's state, an account or the Projects folder. */
async function placeIsProtected(deps: FolderImportDeps, real: string): Promise<boolean> {
  const projectsFolders = await Promise.all(
    (await realFolders((await deps.projectsFolders?.()) ?? [])).map((folder) =>
      identityChain(folder),
    ),
  );
  return touchesProtected(await identityChain(real), [
    ...(await protectedChains(deps)),
    ...projectsFolders,
  ]);
}

/** Whether every folder named lies below `real` as a real folder: "link", true, or false. */
async function folderPath(real: string, names: readonly string[]): Promise<"link" | boolean> {
  let current = real;
  for (const name of names) {
    current = path.join(current, name);
    const stats = await lstatOrNull(current);
    if (stats?.isSymbolicLink()) return "link";
    if (!stats?.isDirectory()) return false;
  }
  return true;
}

/** The names from the named folder down to its `projects` folder, a link, or none. */
async function findProjectsFolder(real: string): Promise<string[] | "link" | null> {
  const candidates =
    path.basename(real) === "projects" ? [[] as string[]] : [["projects"], [".claude", "projects"]];
  for (const names of candidates) {
    const found = await folderPath(real, names);
    if (found === "link") return "link";
    if (found) return names;
  }
  return null;
}

/** Each folder from the named one down must be the daemon user's and writable by nobody else. */
async function ownershipRefusal(
  real: string,
  names: readonly string[],
): Promise<"not_owned" | "writable_by_others" | null> {
  const uid = BigInt(process.geteuid?.() ?? -1);
  const folders = [real, ...names.map((_, index) => path.join(real, ...names.slice(0, index + 1)))];
  for (const folder of folders) {
    const stats = await lstat(folder, { bigint: true });
    if (stats.uid !== uid) return "not_owned";
    if ((stats.mode & 0o022n) !== 0n) return "writable_by_others";
  }
  return null;
}

/** Sign-in and settings files beside the conversations, noticed by name and never opened. */
async function hasSignInFiles(folders: readonly string[]): Promise<boolean> {
  for (const folder of new Set(folders)) {
    for (const name of SIGN_IN_FILE_NAMES) {
      if (await lstatOrNull(path.join(folder, name))) return true;
    }
  }
  return false;
}

/**
 * The folder the owner named, checked before anything in it is read: absolute,
 * resolved once, not one of Vorteo's own folders or an account's, inside the daemon user's home,
 * holding a `projects` folder that is not a link, owned by the daemon's user and not writable by
 * anyone else.
 */
async function resolvePlace(
  deps: FolderImportDeps,
  text: string,
): Promise<ResolvedPlace | { refused: FolderPlaceRefusal }> {
  if (!placeTextAllowed(text)) return { refused: "not_absolute" };
  const real = await realFolderOrNull(text);
  if (!real) return { refused: "not_found" };
  if (await placeIsProtected(deps, real)) return { refused: "protected_folder" };
  if (!strictlyInside(real, await realpath(deps.home))) return { refused: "outside_home" };
  const names = await findProjectsFolder(real);
  if (names === "link") return { refused: "link" };
  if (!names) return { refused: "no_projects_folder" };
  const ownership = await ownershipRefusal(real, names);
  if (ownership) return { refused: ownership };
  const projectsPath = path.join(real, ...names);
  const projects = await searchedFolder(projectsPath);
  if (!projects) return { refused: "link" };
  const signInFiles = await hasSignInFiles([real, path.dirname(projectsPath)]);
  return { real, projects, signInFiles };
}

// ---------------------------------------------------------------------------------------------
// Listing

const STATUS: Record<ListedStatus, string> = {
  ready: "ready",
  "folder-missing": "folder_missing",
  "folder-outside": "bad_folder_text",
  "cannot-check": "cannot_check",
  "too-large": "too_large",
  "other-service": "other_service",
  "unknown-service": "unknown_service",
  "still-open": "still_open",
};

/** What the owner sees for a listed chat: a thread or an account copy first, then the reader's. */
function listedStatus(
  thread: ExistingThread | undefined,
  inAccount: boolean,
  status: ListedStatus,
): string {
  if (thread) return existingStatus(thread);
  return inAccount ? "copy_without_thread" : STATUS[status];
}

function existingStatus(thread: ExistingThread): string {
  return thread.archived ? "archived_in_vorteo" : "in_vorteo";
}

interface DestinationRoots {
  /** Folders a destination may lie inside: the Projects folder, or the home folder without one. */
  roots: string[];
  /** Projects Vorteo already has; a destination may be one of them or lie inside one. */
  projectRoots: string[];
  /** Unresolved lexical roots used to pre-filter untrusted folder labels before any stat/realpath. */
  lexicalRoots: string[];
  lexicalProjectRoots: string[];
  /** True when fallback is the user's home directory rather than explicit Projects folders. */
  usesHomeFallback: boolean;
}

const MAX_SAME_FOLDER_PROBES = 64;
const SAME_FOLDER_PROBE_DEADLINE_MS = 2_000;
const TCC_SENSITIVE_HOME_DIRS = new Set([
  "Desktop",
  "Documents",
  "Downloads",
  "Library",
  "Movies",
  "Music",
  "Pictures",
]);

async function destinationRoots(deps: FolderImportDeps): Promise<DestinationRoots> {
  // With a Projects folder, new projects may only be made inside it, so a destination lies there
  // or in a project Vorteo has. Without one, the home folder takes its place.
  const projectsFolders = (await deps.projectsFolders?.()) ?? [];
  const rawRoots = projectsFolders.length > 0 ? projectsFolders : [deps.home];
  const rawProjectRoots = (await deps.projectRegistry.list())
    .filter((project) => !project.archivedAt)
    .map((project) => project.rootPath);
  const roots = await realFolders(rawRoots);
  const projectRoots = await realFolders(rawProjectRoots);
  return {
    roots,
    projectRoots,
    lexicalRoots: [...new Set([...roots, ...rawRoots.map((entry) => path.resolve(entry))])],
    lexicalProjectRoots: [
      ...new Set([...projectRoots, ...rawProjectRoots.map((entry) => path.resolve(entry))]),
    ],
    usesHomeFallback: projectsFolders.length === 0,
  };
}

function insideDestinationRoots(real: string, allowed: DestinationRoots): boolean {
  return (
    allowed.roots.some((root) => strictlyInside(real, root)) ||
    allowed.projectRoots.some((root) => root === real || strictlyInside(real, root))
  );
}

function passesLexicalDestinationPrefilter(folder: string, allowed: DestinationRoots): boolean {
  const normalized = path.resolve(folder);
  const inProject = allowed.lexicalProjectRoots.some(
    (root) => root === normalized || strictlyInside(normalized, root),
  );
  if (inProject) return true;
  const matchingRoot = allowed.lexicalRoots.find((root) => strictlyInside(normalized, root));
  if (!matchingRoot) return false;
  if (allowed.usesHomeFallback) {
    const firstSegment = path.relative(matchingRoot, normalized).split(path.sep)[0];
    if (firstSegment && TCC_SENSITIVE_HOME_DIRS.has(firstSegment)) return false;
  }
  return true;
}

/** A Host folder at the same path as a project in the copy, offered and never applied. */
async function sameFoldersOnHost(
  deps: FolderImportDeps,
  folders: string[],
  protectedFolders: FileIdentity[][],
): Promise<Map<string, string | null>> {
  const checker = new WorkingFolderChecker();
  const found = new Map<string, string | null>();
  const allowed = await destinationRoots(deps);
  const deadline = Date.now() + SAME_FOLDER_PROBE_DEADLINE_MS;
  let probes = 0;
  try {
    for (const folder of folders) {
      found.set(folder, null);
      if (!labelWorkingFolderText(folder)) continue;
      if (!passesLexicalDestinationPrefilter(folder, allowed)) continue;
      if (probes >= MAX_SAME_FOLDER_PROBES || Date.now() >= deadline) continue;
      probes += 1;
      const check = await checker.check(folder);
      if (check.kind !== "folder") continue;
      if (!insideDestinationRoots(check.real, allowed)) continue;
      if (touchesProtected(await identityChain(check.real), protectedFolders)) continue;
      found.set(folder, check.real);
    }
  } finally {
    checker.close();
  }
  return found;
}

/** Lists the conversations in a named folder. Reads only; nothing is chosen for the owner. */
export async function findFolderConversations(
  deps: FolderImportDeps,
  input: { folder: string },
): Promise<FolderListing | { refused: FolderPlaceRefusal }> {
  const place = await resolvePlace(deps, input.folder);
  if ("refused" in place) return place;
  const now = deps.now?.() ?? Date.now();
  const listing = await listClaudeFolder({
    projects: place.projects,
    workingFolders: "label",
    now,
    ...(deps.limits?.largestBytes ? { limits: { largestBytes: deps.limits.largestBytes } } : {}),
  });
  const existing = await collectExistingThreads(deps);
  const accounts = await deps.claudeAccounts();
  const inAccounts = await transcriptsInAccounts(accounts);
  const listed = new Map<string, ListedConversation>();
  const conversations: AgentImportHostSourceConversation[] = [];
  const perProject = new Map<string, number>();
  for (const conversation of listing.conversations) {
    listed.set(conversation.id, conversation);
    const thread = existing.get(conversation.id);
    perProject.set(conversation.cwd, (perProject.get(conversation.cwd) ?? 0) + 1);
    conversations.push({
      id: conversation.id,
      title: conversation.title,
      sourceCwd: conversation.cwd,
      lastActivityAt: new Date(conversation.lastActivityAt).toISOString(),
      sizeBytes: conversation.size,
      status: listedStatus(thread, inAccounts.has(conversation.id), conversation.status),
      ...(thread && !thread.hidden ? { agentId: thread.agentId } : {}),
      recordedModel: conversation.recorded.model,
      recordedLevel: conversation.recorded.level,
      claudeCodeVersion: conversation.claudeCodeVersion,
      versionTested:
        conversation.claudeCodeVersion !== null &&
        MEASURED_CLAUDE_CODE_VERSIONS.has(conversation.claudeCodeVersion),
    });
  }
  const sameFolders = await sameFoldersOnHost(
    deps,
    [...perProject.keys()],
    await protectedChains(deps),
  );
  const projects = [...perProject].map(([sourceCwd, count]) => ({
    sourceCwd,
    conversations: count,
    sameFolderOnHost: sameFolders.get(sourceCwd) ?? null,
  }));
  return {
    listingId: randomUUID(),
    createdAt: now,
    conversations,
    projects,
    accounts: accounts.map(({ providerId, label }) => ({ providerId, label })),
    skipped: { ...listing.skipped },
    notShown: listing.notShown,
    stopped: listing.stopped,
    signInFiles: place.signInFiles,
    source: { projects: place.projects, place: place.real, listed },
  };
}

/**
 * The conversation ids whose transcripts already sit in a Claude account's own folder. One that
 * no thread holds is left from an interrupted run, or is a chat of that account: the folder
 * import does not bring it in again, and says so.
 */
async function transcriptsInAccounts(
  accounts: readonly FolderImportAccount[],
): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const account of accounts) {
    const projects = path.join(account.home, "projects");
    const folders = await readdir(projects, { withFileTypes: true }).catch(() => []);
    for (const folder of folders) {
      if (!folder.isDirectory()) continue;
      const files = await readdir(path.join(projects, folder.name)).catch(() => []);
      for (const file of files)
        if (file.endsWith(".jsonl")) ids.add(file.slice(0, -".jsonl".length));
    }
  }
  return ids;
}

// ---------------------------------------------------------------------------------------------
// Import

interface Destination {
  sourceCwd: string;
  real: string | null;
  account: FolderImportAccount | null;
  refusal: "destination_refused" | "account_refused" | null;
}

/** Checks each destination the owner chose again on the Host, whatever the screen offered. */
async function resolveDestinations(
  deps: FolderImportDeps,
  listing: FolderListing,
  requested: AgentImportHostSourceDestination[],
): Promise<Map<string, Destination>> {
  const accounts = await deps.claudeAccounts();
  const protectedFolders = await protectedChains(deps);
  const placeChain = await identityChain(listing.source.place);
  // Where a project may land: the home folder, the Projects folder, or a project Vorteo has.
  const allowed = await destinationRoots(deps);
  const destinations = new Map<string, Destination>();
  for (const choice of requested) {
    if (destinations.has(choice.sourceCwd)) continue;
    const account = accounts.find((candidate) => candidate.providerId === choice.providerId);
    let real: string | null = null;
    if (path.isAbsolute(choice.destination) && !choice.destination.includes("\0")) {
      real = await realpath(choice.destination).catch(() => null);
    }
    let refusal: Destination["refusal"] = null;
    if (
      !real ||
      !(await deps.isDirectory(real)) ||
      !insideDestinationRoots(real, allowed) ||
      touchesProtected(await identityChain(real), [...protectedFolders, placeChain])
    ) {
      refusal = "destination_refused";
    } else if (!account) {
      refusal = "account_refused";
    }
    destinations.set(choice.sourceCwd, {
      sourceCwd: choice.sourceCwd,
      real,
      account: account ?? null,
      refusal,
    });
  }
  return destinations;
}

interface Planned {
  index: number;
  /** The searched folder, by the identity the listing recorded. */
  projects: SearchedFolder;
  conversation: ListedConversation;
  destination: Destination & { real: string; account: FolderImportAccount };
  placement: ImportPlacement;
}

function baseItem(conversation: AgentImportHostSourceConversation): AgentImportHostSourceResult {
  return {
    id: conversation.id,
    title: conversation.title,
    sourceCwd: conversation.sourceCwd,
    outcome: "skipped",
  };
}

/**
 * Plans the chosen conversations and, unless this is a dry run, brings them in. Existing threads
 * are read again here, so a re-run, or a thread made since the listing, adds nothing.
 */
export async function importFolderConversations(
  deps: FolderImportDeps,
  listing: FolderListing,
  request: FolderImportRequest,
  hooks: FolderImportHooks = {},
): Promise<FolderImportResult> {
  const dryRun = request.dryRun === true;
  const now = deps.now?.() ?? Date.now();
  if (now - listing.createdAt > FOLDER_LISTING_MAX_AGE_MS) {
    return { dryRun, items: [], code: "listing_expired" };
  }
  if (request.conversationIds.length > BATCH_LIMIT) {
    return { dryRun, items: [], code: "too_many" };
  }
  const plan = () => planFolderImport(deps, listing, request, dryRun);
  if (dryRun) return { dryRun, items: (await plan()).items, code: null };
  return runOneImportBatch(deps.agentManager, async () => {
    // A run can wait behind another batch: check the listing and the installation again now.
    const startedAt = deps.now?.() ?? Date.now();
    if (startedAt - listing.createdAt > FOLDER_LISTING_MAX_AGE_MS) {
      return { dryRun, items: [], code: "listing_expired" };
    }
    const refusal = (await deps.installationRefusal?.()) ?? null;
    if (refusal) return { dryRun, items: [], code: refusal };
    const { items, planned } = await plan();
    const held = await collectExistingThreads(deps);
    const run: RunMark = {
      runId: randomUUID(),
      source: path.basename(listing.source.place),
      since: new Date(startedAt).toISOString(),
    };
    let completed = 0;
    for (const entry of planned) {
      items[entry.index] = await importOneSafely(
        deps,
        entry,
        items[entry.index]!,
        held,
        run,
        request.settings === "own",
      );
      completed += 1;
      hooks.onItem?.(items[entry.index]!, completed, planned.length);
    }
    return { dryRun, items, code: null };
  });
}

async function planFolderImport(
  deps: FolderImportDeps,
  listing: FolderListing,
  request: FolderImportRequest,
  dryRun: boolean,
): Promise<{ items: AgentImportHostSourceResult[]; planned: Planned[] }> {
  const byId = new Map(
    listing.conversations.map((conversation) => [conversation.id, conversation]),
  );
  const destinations = await resolveDestinations(deps, listing, request.destinations);
  const existing = await collectExistingThreads(deps);
  const items: AgentImportHostSourceResult[] = [];
  const planned: Planned[] = [];
  const seen = new Set<string>();
  for (const id of request.conversationIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const shown = byId.get(id);
    const listed = listing.source.listed.get(id);
    if (!shown || !listed) {
      items.push({ id, title: null, sourceCwd: "", outcome: "skipped", reason: "not_found" });
      continue;
    }
    const base = baseItem(shown);
    const thread = existing.get(id);
    const destination = destinations.get(listed.cwd);
    if (thread) {
      items.push({
        ...base,
        reason: existingStatus(thread),
        ...(thread.hidden ? {} : { agentId: thread.agentId }),
      });
    } else if (shown.status === "copy_without_thread") {
      items.push({ ...base, reason: "copy_without_thread" });
    } else if (listed.status !== "ready") {
      items.push({ ...base, reason: STATUS[listed.status] });
    } else if (!destination) {
      items.push({ ...base, reason: "no_destination" });
    } else if (destination.refusal || !destination.real || !destination.account) {
      items.push({ ...base, reason: destination.refusal ?? "destination_refused" });
    } else {
      // A dry run reads and rebuilds the chat, writing nothing, so Check can say what is left
      // out and which chats cannot come in. A real run does the same again at the copy.
      const checked = dryRun
        ? await checkClaudeConversation({
            projects: listing.source.projects,
            id,
            record: listed.record,
            workingFolder: destination.real,
            ...copyLimits(deps),
          })
        : null;
      if (checked && "refused" in checked) {
        items.push({ ...base, reason: copyReason(checked.refused) });
        continue;
      }
      const placement = await deps.workspaceProvisioning.describeImportPlacement(destination.real);
      planned.push({
        index: items.length,
        projects: listing.source.projects,
        conversation: listed,
        destination: { ...destination, real: destination.real, account: destination.account },
        placement,
      });
      items.push({
        ...base,
        outcome: "will_import",
        destination: destination.real,
        providerId: destination.account.providerId,
        placement: toPlacementPayload(placement),
        ...(checked ? { leftOut: checked.checked.leftOut } : {}),
      });
    }
  }
  return { items, planned };
}

function copyLimits(deps: FolderImportDeps): { limits?: { transcriptBytes: number } } {
  const largest = deps.limits?.largestBytes;
  return largest ? { limits: { transcriptBytes: largest } } : {};
}

/** A copier refusal as the fixed code the owner sees. */
function copyReason(refusal: string): string {
  return refusal === "unreadable-record" ? "not_importable" : refusal.replaceAll("-", "_");
}

/** What every thread of one run records about where it came from. */
interface RunMark {
  runId: string;
  source: string;
  since: string;
}

async function importOneSafely(
  deps: FolderImportDeps,
  entry: Planned,
  base: AgentImportHostSourceResult,
  held: Map<string, ExistingThread>,
  run: RunMark,
  ownSettings: boolean,
): Promise<AgentImportHostSourceResult> {
  try {
    return await importOne(deps, entry, base, held, run, ownSettings);
  } catch (error) {
    // Fixed codes only: nothing that names a path or a title reaches the log.
    deps.logger.warn(
      { errorName: error instanceof Error ? error.name : "unknown" },
      "Folder conversation import failed",
    );
    return { ...base, outcome: "failed", reason: "import_failed" };
  }
}

async function importOne(
  deps: FolderImportDeps,
  entry: Planned,
  base: AgentImportHostSourceResult,
  held: Map<string, ExistingThread>,
  run: RunMark,
  ownSettings: boolean,
): Promise<AgentImportHostSourceResult> {
  const { conversation, destination } = entry;
  const thread = held.get(conversation.id);
  if (thread) {
    return {
      ...base,
      outcome: "skipped",
      reason: existingStatus(thread),
      ...(thread.hidden ? {} : { agentId: thread.agentId }),
    };
  }
  const copy = await copyClaudeConversation({
    projects: entry.projects,
    id: conversation.id,
    record: conversation.record,
    targetConfigDir: destination.account.home,
    workingFolder: destination.real,
    ...copyLimits(deps),
  });
  if ("refused" in copy) {
    const reason = copyReason(copy.refused);
    return { ...base, outcome: copy.refused === "changed" ? "skipped" : "failed", reason };
  }
  let agentId: string;
  let timelineItems: number;
  try {
    const imported = await importProviderSession({
      request: {
        provider: destination.account.providerId,
        providerHandleId: conversation.id,
        cwd: destination.real,
        requestId: `folder-import:${destination.account.providerId}:${conversation.id}`,
        importHold: {
          since: run.since,
          modeId: HELD_CLAUDE_MODE,
          origin: { source: run.source, sha256: copy.copied.sourceSha256, runId: run.runId },
        },
        // A setting taken from the file is the file's say; only the owner's choice applies it.
        useRecordedSettings: ownSettings,
      },
      workspaceProvisioning: deps.workspaceProvisioning,
      agentManager: deps.agentManager,
      agentStorage: deps.agentStorage,
      logger: deps.logger,
    });
    agentId = imported.snapshot.id;
    timelineItems = imported.timelineSize;
  } catch (error) {
    // The copy goes again only when no thread holds it; a thread without its transcript breaks.
    const holders = (await deps.agentStorage.list()).filter((record) =>
      holdsProviderSession(record.persistence, conversation.id),
    );
    if (holders.length === 0) await removeUncreatedCopy(copy.copied);
    throw error;
  }
  held.set(conversation.id, { agentId, archived: false, hidden: false });

  const failed = await verifyHeldThread(deps, entry, agentId, copy.copied.sourceSha256);
  // Unloaded, as after a restart, so a large batch leaves no provider process per thread.
  await deps.agentManager.closeAgent(agentId).catch(() => undefined);
  return {
    ...base,
    agentId,
    timelineItems,
    leftOut: copy.copied.leftOut,
    verified: failed.length === 0,
    ...(failed.length > 0
      ? { outcome: "failed", reason: "not_verified", failedChecks: failed }
      : { outcome: "imported" }),
  };
}

type StoredRecord = NonNullable<Awaited<ReturnType<FolderImportDeps["agentStorage"]["get"]>>>;

/** The record's own checks: saved, the same chat on the chosen account and folder, held, marked. */
function recordFailures(
  record: StoredRecord | null | undefined,
  entry: Planned,
  sourceSha256: string,
): string[] {
  if (!record) return ["thread_saved", "same_conversation", "chosen_folder", "held"];
  const { conversation, destination } = entry;
  const hold = record.config?.importHold;
  const checks: Array<[string, boolean]> = [
    ["thread_saved", !record.archivedAt],
    [
      "same_conversation",
      record.provider === destination.account.providerId &&
        holdsProviderSession(record.persistence, conversation.id),
    ],
    ["chosen_folder", createRealpathAwarePathMatcher(destination.real)(record.cwd)],
    ["held", hold?.modeId === HELD_CLAUDE_MODE && record.config?.modeId === HELD_CLAUDE_MODE],
    ["origin_recorded", hold?.origin?.sha256 === sourceSha256],
  ];
  return checks.filter(([, passed]) => !passed).map(([name]) => name);
}

/** Whether the thread sits in the project the plan named, neither archived. */
async function inPlannedProject(
  deps: FolderImportDeps,
  record: StoredRecord | null | undefined,
  placement: ImportPlacement,
): Promise<boolean> {
  const workspace = record?.workspaceId
    ? await deps.workspaceRegistry.get(record.workspaceId)
    : null;
  if (!workspace || workspace.archivedAt) return false;
  const project = await deps.projectRegistry.get(workspace.projectId);
  return Boolean(project && !project.archivedAt && isPlannedProject(placement, project));
}

/** Re-reads what the import created and returns the checks that did not pass. */
async function verifyHeldThread(
  deps: FolderImportDeps,
  entry: Planned,
  agentId: string,
  sourceSha256: string,
): Promise<string[]> {
  const record = await deps.agentStorage.get(agentId);
  const failed = recordFailures(record, entry, sourceSha256);
  if (!(await inPlannedProject(deps, record, entry.placement))) failed.push("planned_project");
  if (!deps.agentManager.getAgent(agentId) || deps.agentManager.getTimeline(agentId).length === 0) {
    failed.push("history_loaded");
  }
  return failed;
}
