import {
  applySidebarStatePatch,
  mergeSidebarStatePatch,
  type SidebarState,
  type SidebarStatePatch,
  type SidebarStateSnapshot,
  type SidebarStateChange,
} from "@getpaseo/protocol/sidebar-state";
import {
  SIDEBAR_STRUCTURAL_PATCH_REFUSED,
  SidebarStructuralPatchError,
} from "@getpaseo/protocol/sidebar-tree";

export type SidebarSyncStatus = "loading" | "syncing" | "synced" | "pending";
export type SidebarSyncReadResult = SidebarStateSnapshot & { notModified?: boolean };
export interface SidebarSyncPorts {
  pendingKey: string;
  read(ifNoneMatchRevision?: number): Promise<SidebarSyncReadResult>;
  change(change: SidebarStateChange): Promise<SidebarStateSnapshot>;
  readLocal(): SidebarState;
  applyLocal(state: SidebarState): void;
  loadPending(): Promise<SidebarStatePatch[]>;
  savePending(patches: SidebarStatePatch[]): Promise<void>;
  status(status: SidebarSyncStatus, error?: string): void;
  /**
   * Splits what is about to be sent into what the Host can store now and what must wait, or
   * `held: null` when all of it can go. Held edits stay queued and are never reported as saved.
   */
  hold?(patch: SidebarStatePatch): SidebarHeldPatch;
}

export interface SidebarHeldPatch {
  send: SidebarStatePatch;
  held: SidebarStatePatch | null;
}

/**
 * Shown while folder edits wait for a sidebar host that does not file threads: one not yet
 * updated, or one where the owner turned the feature off.
 */
export const SIDEBAR_HELD_EDITS_ERROR =
  "Folder changes are saved when the sidebar host files threads again.";

// React effects can remount while an earlier AsyncStorage write is still running.
// Enqueue reads too: the next instance must load all pre-stop edits before saving.
const pendingStorage = new Map<string, Promise<void>>();

function withPendingStorage<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = pendingStorage.get(key) ?? Promise.resolve();
  const result = previous.then(operation);
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  pendingStorage.set(key, settled);
  void settled.then(() => {
    if (pendingStorage.get(key) === settled) pendingStorage.delete(key);
    return undefined;
  });
  return result;
}

export interface SidebarBatch {
  /** How many waiting patches, from the front, the batch takes. */
  count: number;
  patch: SidebarStatePatch;
}

/**
 * A patch that is always sent by itself (the protocol's rules for structural edits): a structural
 * edit of the folder tree, which carries an `editId` and whose result depends on the tree when it
 * runs; a set-up, which the Host applies before everything else in its patch; an arrangement of
 * the folder tree's order, which a merge would reduce to its later list; and a dropped thread
 * entry. Everything else merges by key.
 */
function sendsAlone(patch: SidebarStatePatch): boolean {
  return (
    patch.editId !== undefined ||
    patch.createIfAbsent !== undefined ||
    patch.treeOrder !== undefined ||
    patch.dropEntries !== undefined
  );
}

/** The Host's own record of the structural edits it applied: kept in the cache, never sent. */
function withoutHostRecords(patch: SidebarStatePatch): SidebarStatePatch {
  const { appliedEdits: _appliedEdits, ...sent } = patch;
  return sent;
}

/**
 * The next waiting edits to send as one change: the first, and each one behind it for as long as
 * neither it nor what is gathered must go alone. The answer to one change is awaited before the
 * next is sent, so the Host applies them in the order they were made.
 */
export function nextSidebarBatch(pending: readonly SidebarStatePatch[]): SidebarBatch {
  const first = pending[0];
  if (first === undefined) return { count: 0, patch: {} };
  let patch = mergeSidebarStatePatch({}, withoutHostRecords(first));
  let count = 1;
  for (const later of pending.slice(1)) {
    if (sendsAlone(patch) || sendsAlone(later)) break;
    patch = mergeSidebarStatePatch(patch, withoutHostRecords(later));
    count += 1;
  }
  return { count, patch };
}

function firstAlone(pending: readonly SidebarStatePatch[]): SidebarBatch {
  return nextSidebarBatch(pending.slice(0, 1));
}

interface RefusedChange {
  kind: "refused";
  message: string;
}
type SentChange = { kind: "answered"; snapshot: SidebarStateSnapshot } | RefusedChange;

/** The Host refused a structural patch whole: it held two kinds, or no `editId`. */
function isRefusedWhole(
  error: unknown,
): error is Error & { code: typeof SIDEBAR_STRUCTURAL_PATCH_REFUSED } {
  return (
    error instanceof Error && "code" in error && error.code === SIDEBAR_STRUCTURAL_PATCH_REFUSED
  );
}

/**
 * A Host state with the waiting edits replayed on top. A waiting patch the protocol refuses whole
 * is left out of what is shown: the Host refuses it too, and it leaves the queue when sent. Were
 * it replayed, every state would fail to show and nothing behind it would ever be sent.
 */
function withWaitingEdits(
  state: SidebarState,
  pending: readonly SidebarStatePatch[],
): SidebarState {
  return pending.reduce((shown, patch) => {
    try {
      return applySidebarStatePatch(shown, patch);
    } catch (error) {
      if (error instanceof SidebarStructuralPatchError) return shown;
      throw error;
    }
  }, state);
}

export class SidebarSync {
  private pending: SidebarStatePatch[] = [];
  private persistence: Promise<void> = Promise.resolve();
  private readonly loaded: Promise<void>;
  private hasLoaded = false;
  private running: Promise<void> | null = null;
  private stopped = false;
  private dirty = false;
  private revision = -1;

  constructor(private readonly ports: SidebarSyncPorts) {
    this.loaded = withPendingStorage(ports.pendingKey, () => ports.loadPending()).then(
      (pending) => {
        this.pending = [...pending, ...this.pending];
        this.hasLoaded = true;
        return undefined;
      },
    );
  }

  stop(): void {
    this.stopped = true;
  }

  record(patch: SidebarStatePatch): void {
    if (this.stopped) return;
    this.pending.push(patch);
    this.ports.status("syncing");
    this.persist();
    void this.refresh();
  }

  private persist(): void {
    this.dirty = true;
    // Snapshot after loading the outbox so early clicks cannot discard retained edits.
    // Reserve the shared queue slot synchronously, before a replacement can load.
    // Saves already queued at stop still persist edits recorded by this instance.
    this.persistence = withPendingStorage(this.ports.pendingKey, async () => {
      await this.loaded;
      const patches = [...this.pending];
      await this.ports.savePending(patches);
      if (
        patches.length === this.pending.length &&
        patches.every((patch, index) => patch === this.pending[index])
      )
        this.dirty = false;
    });
  }

  /**
   * Shows a Host state with the waiting edits replayed on top. A read or a pushed state is taken
   * only when newer than what was seen. The answer to this client's own change is taken at the
   * same revision too: that is how the Host answers a write it refused or stripped, and the
   * optimistic copy of that write must give way to it.
   */
  private accept(snapshot: SidebarStateSnapshot, source: "read" | "reply"): void {
    if (this.stopped || snapshot.state === null) return;
    const isOlder = snapshot.revision < this.revision;
    const isSameRevision = snapshot.revision === this.revision;
    if (isOlder || (isSameRevision && source === "read")) return;
    this.revision = snapshot.revision;
    const state = withWaitingEdits(snapshot.state, this.pending);
    this.ports.applyLocal(state);
  }

  applyRemoteSnapshot(snapshot: SidebarStateSnapshot): void {
    if (this.stopped) return;
    const apply = () => {
      if (this.stopped) return;
      this.accept(snapshot, "read");
      if (this.pending.length === 0 && !this.running) {
        this.ports.status("synced");
      }
    };
    if (this.hasLoaded) {
      apply();
    } else {
      void this.loaded.then(apply).catch(() => undefined);
    }
  }

  refresh(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) return this.running;
    this.running = this.synchronize()
      .catch((error: unknown) => {
        if (!this.stopped)
          this.ports.status(
            "pending",
            error instanceof Error ? error.message : "Unable to sync sidebar.",
          );
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  /** Takes a sent batch out of the queue, leaving any held part in its place, and saves it. */
  private async takeOut(
    start: number,
    count: number,
    held: SidebarStatePatch | null,
  ): Promise<number> {
    this.pending.splice(start, count, ...(held === null ? [] : [held]));
    this.persist();
    await this.persistence;
    return held === null ? start : start + 1;
  }

  /** Shows the Host's state when it changed, and seeds a Host that has none yet. */
  private async readHost(): Promise<void> {
    const ifNoneMatchRevision = this.revision >= 0 ? this.revision : undefined;
    const readResult = await this.ports.read(ifNoneMatchRevision);
    if (this.stopped || readResult.notModified) return;
    let snapshot: SidebarStateSnapshot = readResult;
    if (snapshot.state === null) {
      snapshot = await this.ports.change({ type: "initialize", state: this.ports.readLocal() });
    }
    this.accept(snapshot, "read");
  }

  private async sendChange(patch: SidebarStatePatch): Promise<SentChange> {
    try {
      return { kind: "answered", snapshot: await this.ports.change({ type: "patch", patch }) };
    } catch (error) {
      if (!isRefusedWhole(error)) throw error;
      return { kind: "refused", message: error.message };
    }
  }

  /**
   * No app sender builds a patch the Host refuses whole, so this is a bug's path. Retrying it
   * would block every edit behind it for good, so it has left the queue and the Host's state is
   * shown instead.
   */
  private async answerRefusal(
    patch: SidebarStatePatch,
    refusal: RefusedChange,
  ): Promise<SidebarStateSnapshot> {
    console.warn("[SidebarSync] the sidebar host refused a structural patch whole", {
      error: refusal.message,
      patch,
    });
    return this.ports.read();
  }

  private async synchronize(): Promise<void> {
    await this.loaded;
    if (this.stopped) return;
    if (this.dirty) this.persist();
    await this.persistence;
    if (this.stopped) return;
    await this.readHost();
    if (this.stopped) return;
    // Edits before `start` are held: the Host cannot store them yet. They wait in place, in
    // order, and the edits behind them still go.
    let start = 0;
    // After the Host refused a merged batch whole, its patches go one at a time, so only the
    // patch it refuses is taken out.
    let singly = 0;
    while (!this.stopped && start < this.pending.length) {
      this.ports.status("syncing");
      await this.persistence;
      if (this.stopped) return;
      const waiting = this.pending.slice(start);
      const { count, patch } = singly > 0 ? firstAlone(waiting) : nextSidebarBatch(waiting);
      singly = Math.max(0, singly - count);
      const { send, held } = this.ports.hold?.(patch) ?? { send: patch, held: null };
      if (held !== null && Object.keys(send).length === 0) {
        start += count;
        continue;
      }
      const sent = await this.sendChange(send);
      if (sent.kind === "refused" && count > 1) {
        singly = count;
        continue;
      }
      // The remote write may have succeeded. Keep its patch for replay rather
      // than letting an obsolete instance overwrite its successor's outbox.
      if (this.stopped) return;
      start = await this.takeOut(start, count, held);
      const answer =
        sent.kind === "answered" ? sent.snapshot : await this.answerRefusal(send, sent);
      if (this.stopped) return;
      // The batch is out of the queue first, so the answer replaces its optimistic copy.
      this.accept(answer, "reply");
    }
    if (this.stopped) return;
    if (start > 0) this.ports.status("pending", SIDEBAR_HELD_EDITS_ERROR);
    else this.ports.status("synced");
  }
}
