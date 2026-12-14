import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";

import { keepOutOfTimeMachine } from "../time-machine-exclusion.js";

/**
 * Where this host keeps the keys its provider accounts send to their own endpoints, such as a
 * model gateway's key. One private file per account, named by the account's provider id, holding
 * the key together with the address it was given for. A key is handed out only to the account it
 * belongs to and only for that address, so changing an account's address by any route never
 * sends its key somewhere new.
 *
 * Private files, not the macOS Keychain, on purpose: an item `/usr/bin/security` creates for
 * this daemon is readable by every process of the same user without a prompt, so the Keychain
 * protects nothing a 0600 file does not, and each Keychain call is a child process. The
 * installation keeps its own keys and delivered Claude tokens the same way.
 *
 * Saves, removals and pruning take one lock per folder in this process, so a prune never races a
 * save; create the store once at startup and pass that instance on. Save a key only after its
 * account entry is in the settings: a prune removes every key whose account is not there.
 *
 * Residual: the folder is checked by path before each use, not through an open handle, since
 * Node has no openat. Only a process of the daemon's own user, which can read every key anyway,
 * could swap it between the check and the use. Files are opened without following links and
 * checked through the open handle.
 */
export interface HostKeyStore {
  /** The account's key and the address it was saved for, only when that is this address. */
  keyFor(accountId: string, address: string): Promise<HostKeyLookup>;
  /** Replaces the account's key and the address it is for. */
  save(accountId: string, record: HostKeyRecord): Promise<void>;
  /** Removing a key that is not there is not an error. */
  remove(accountId: string): Promise<void>;
  /**
   * Removes the key of every account `isConfigured` rejects, asked one account at a time just
   * before its removal, and any key copy a failed or interrupted save left behind.
   */
  prune(isConfigured: (accountId: string) => boolean | Promise<boolean>): Promise<string[]>;
  /** Accounts that hold a key. */
  accounts(): Promise<string[]>;
  /** Marks an existing key folder for exclusion from backups again, where the platform has them. */
  protect(): Promise<void>;
}

export interface HostKeyRecord {
  address: string;
  key: string;
}

export type HostKeyLookup =
  /** `address` is the canonical form the key was saved for; send the key there. */
  | { outcome: "ok"; key: string; address: string }
  | { outcome: "missing" }
  /** A key exists, for another address. It is not handed out. */
  | { outcome: "address_changed" };

/** Never carries a key or an address in its message. */
export class HostKeyStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostKeyStoreError";
  }
}

/**
 * The folder's name is also on the installation snapshot's skip list, so it is distinctive:
 * snapshots skip a name wherever it appears.
 */
export const HOST_KEY_DIRECTORY_NAME = "vorteo-host-keys";

/** A provider id that can name a key file. */
const ACCOUNT_ID_PATTERN = /^[a-z][a-z0-9-]{0,99}$/;
/** The temporary file a save writes before renaming it into place. */
const TEMPORARY_PATTERN = /^\.[a-z][a-z0-9-]{0,99}\.\d+\.[0-9a-f-]{36}$/;

const FILE_SUFFIX = ".json";

/** One lock per key folder in this process, shared by every store instance for that folder. */
const folderLocks = new Map<string, Promise<unknown>>();

const NOT_PRIVATE_FOLDER =
  "The host key folder must be a folder of the daemon's user that nobody else can open, not a link";
const NOT_PRIVATE_FILE =
  "A host key must be a file of the daemon's user that nobody else can read, not a link";

export function hostKeyDirectory(daemonHome: string): string {
  return path.join(daemonHome, HOST_KEY_DIRECTORY_NAME);
}

/**
 * The file that holds an account's key, or undefined for an id the store would refuse. Only a
 * reader that applies the store's own checks may open it: a private regular file of the
 * daemon's user, not a link, for the address the key was saved for.
 */
export function hostKeyFile(daemonHome: string, accountId: string): string | undefined {
  if (!ACCOUNT_ID_PATTERN.test(accountId)) return undefined;
  return path.join(hostKeyDirectory(daemonHome), `${accountId}${FILE_SUFFIX}`);
}

/**
 * The form two addresses are compared in: scheme, host and port as `URL` normalises them, and
 * the path without trailing slashes. Null for anything that is not a plain http or https
 * address, including one with credentials, a query or a fragment.
 */
export function normalizeKeyAddress(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
}

/** Marks a folder for exclusion from backups; resolves whether it now carries the mark. */
export type BackupExclusion = (directory: string) => Promise<boolean>;

interface StoreLogger {
  warn(bindings: Record<string, unknown>, message: string): void;
}

export interface HostKeyStoreOptions {
  platform?: NodeJS.Platform;
  /** Checked and applied on every save and by `protect`, on a Mac. */
  excludeFromBackups?: BackupExclusion;
  /** Whether an account is configured now. A key is saved only for a configured account. */
  isConfigured?: (accountId: string) => boolean;
  logger?: StoreLogger;
}

export function createHostKeyStore(
  daemonHome: string,
  options: HostKeyStoreOptions = {},
): HostKeyStore {
  const directory = hostKeyDirectory(daemonHome);
  const platform = options.platform ?? process.platform;
  const excludeFromBackups = options.excludeFromBackups ?? keepOutOfTimeMachine;
  /** One save, removal or prune at a time on this folder, whichever instance asks. */
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const key = path.resolve(directory);
    const tail = folderLocks.get(key) ?? Promise.resolve();
    const result = tail.then(work, work);
    folderLocks.set(
      key,
      result.then(
        () => undefined,
        () => undefined,
      ),
    );
    return result;
  }

  function fileFor(accountId: string): string {
    if (!ACCOUNT_ID_PATTERN.test(accountId)) {
      throw new HostKeyStoreError(
        "A key can be kept only for an account id of lower-case letters, digits and hyphens",
      );
    }
    return path.join(directory, `${accountId}${FILE_SUFFIX}`);
  }

  /**
   * False when the folder does not exist yet. A folder that others can open is refused for
   * reading and saving; removing from it is still allowed, since that only lowers exposure.
   */
  async function checkDirectory(purpose: "use" | "remove"): Promise<boolean> {
    const info = await statOrNull(directory);
    if (!info) return false;
    const usable = purpose === "use" ? ownedPrivately(info, platform) : ownedByUs(info);
    if (!info.isDirectory() || !usable) throw new HostKeyStoreError(NOT_PRIVATE_FOLDER);
    return true;
  }

  async function protectFolder(): Promise<void> {
    if (platform !== "darwin") return;
    const marked = await excludeFromBackups(directory).catch(() => false);
    if (!marked) {
      options.logger?.warn({}, "Could not keep the host key folder out of Time Machine");
    }
  }

  async function ensureDirectory(): Promise<void> {
    if (!(await checkDirectory("use"))) {
      try {
        // Not recursive: the daemon home exists, and a missing home is an error worth seeing.
        await mkdir(directory, { mode: 0o700 });
      } catch (error) {
        if (!isErrorCode(error, "EEXIST")) throw error;
      }
      await checkDirectory("use");
    }
    await protectFolder();
  }

  async function read(accountId: string): Promise<HostKeyRecord | null> {
    const file = fileFor(accountId);
    if (!(await checkDirectory("use"))) return null;
    let handle;
    try {
      // O_NOFOLLOW, then checks on the opened file itself: what is checked is what is read.
      // O_NONBLOCK: a named pipe planted at the path is refused below instead of hanging here.
      handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      if (isErrorCode(error, "ENOENT")) return null;
      if (isErrorCode(error, "ELOOP")) throw new HostKeyStoreError(NOT_PRIVATE_FILE);
      throw new HostKeyStoreError("The host key store could not be read");
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || !ownedPrivately(info, platform) || info.nlink !== 1) {
        throw new HostKeyStoreError(NOT_PRIVATE_FILE);
      }
      const parsed = parseRecord(await handle.readFile("utf8"));
      if (!parsed) throw new HostKeyStoreError("A host key file could not be read");
      return parsed;
    } finally {
      await handle.close();
    }
  }

  async function writeRecord(accountId: string, address: string, key: string): Promise<void> {
    const file = fileFor(accountId);
    // Asked inside the lock, so a key is never saved for an account a cleanup just removed.
    if (options.isConfigured && !options.isConfigured(accountId)) {
      throw new HostKeyStoreError("This account is not configured here, so its key is not kept");
    }
    await ensureDirectory();
    const existing = await statOrNull(file);
    if (existing && (!existing.isFile() || !ownedPrivately(existing, platform))) {
      throw new HostKeyStoreError(NOT_PRIVATE_FILE);
    }
    const temporary = path.join(directory, `.${accountId}.${process.pid}.${randomUUID()}`);
    // O_EXCL and O_NOFOLLOW: the temporary file is new and never a link someone placed.
    const handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      try {
        await handle.writeFile(JSON.stringify({ version: 1, address, key }));
        await handle.sync();
      } finally {
        await handle.close();
      }
      // Rename replaces a directory entry; it never writes through a link.
      await rename(temporary, file);
    } catch (error) {
      // A partial or complete copy of the key must not stay behind.
      await rm(temporary, { force: true });
      throw error;
    }
  }

  async function removeEntry(name: string): Promise<void> {
    // Removing a link removes the link, never what it points at.
    await rm(path.join(directory, name), { force: true });
  }

  /** One entry that cannot be removed, such as a planted folder, does not stop a prune. */
  async function removeOrLog(name: string): Promise<boolean> {
    try {
      await removeEntry(name);
      return true;
    } catch (error) {
      options.logger?.warn({ err: error, entry: name }, "Could not remove a host key folder entry");
      return false;
    }
  }

  return {
    async keyFor(accountId, address) {
      const record = await read(accountId);
      if (!record) return { outcome: "missing" };
      const asked = normalizeKeyAddress(address);
      const saved = normalizeKeyAddress(record.address);
      if (asked === null || saved === null || asked !== saved) {
        return { outcome: "address_changed" };
      }
      return { outcome: "ok", key: record.key, address: saved };
    },

    async save(accountId, record) {
      const address = normalizeKeyAddress(record.address);
      if (address === null) {
        throw new HostKeyStoreError("A key needs a plain http or https address");
      }
      const { key } = record;
      if (!key || key !== key.trim() || hasControlCharacter(key)) {
        throw new HostKeyStoreError(
          "A key cannot be empty or carry surrounding spaces, line breaks or other control characters",
        );
      }
      await exclusive(() => writeRecord(accountId, address, key));
    },

    async remove(accountId) {
      const file = fileFor(accountId);
      await exclusive(async () => {
        if (await checkDirectory("remove")) await removeEntry(path.basename(file));
      });
    },

    prune(isConfigured) {
      return exclusive(async () => {
        if (!(await checkDirectory("remove"))) return [];
        const removed: string[] = [];
        for (const name of await readdir(directory)) {
          // No save runs while this lock is held, so every temporary file is a leftover.
          if (TEMPORARY_PATTERN.test(name)) {
            await removeOrLog(name);
            continue;
          }
          if (!name.endsWith(FILE_SUFFIX)) continue;
          const accountId = name.slice(0, -FILE_SUFFIX.length);
          if (!ACCOUNT_ID_PATTERN.test(accountId) || (await isConfigured(accountId))) continue;
          if (await removeOrLog(name)) removed.push(accountId);
        }
        return removed;
      });
    },

    async accounts() {
      if (!(await checkDirectory("use"))) return [];
      const names = await readdir(directory);
      return names
        .filter((name) => name.endsWith(FILE_SUFFIX) && !name.startsWith("."))
        .map((name) => name.slice(0, -FILE_SUFFIX.length))
        .filter((accountId) => ACCOUNT_ID_PATTERN.test(accountId))
        .sort();
    },

    async protect() {
      if (await statOrNull(directory)) await protectFolder();
    },
  };
}

async function statOrNull(target: string): Promise<Stats | null> {
  try {
    return await lstat(target);
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return null;
    throw new HostKeyStoreError("The host key store could not be read");
  }
}

/**
 * A key is printable ASCII only: control characters end up quoted in error messages, and a key
 * travels in an HTTP header, which carries nothing else unencoded.
 */
function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 0x21 || code > 0x7e) return true;
  }
  return false;
}

function isErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/** This user's. Off POSIX there is no owner to compare; the profile's own access rules apply. */
function ownedByUs(info: Stats): boolean {
  const uid = process.getuid?.();
  return uid === undefined || info.uid === uid;
}

/** This user's, and no permission bits for group or others. */
function ownedPrivately(info: Stats, platform: NodeJS.Platform = process.platform): boolean {
  if (!ownedByUs(info)) return false;
  return platform === "win32" || (info.mode & 0o077) === 0;
}

function parseRecord(text: string): HostKeyRecord | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) return null;
    if (!("address" in value) || !("key" in value)) return null;
    const { address, key } = value;
    if (
      typeof address !== "string" ||
      typeof key !== "string" ||
      !key ||
      key !== key.trim() ||
      hasControlCharacter(key)
    )
      return null;
    return { address, key };
  } catch {
    return null;
  }
}
