import {
  parseTreeFolderEntry,
  treeFolderEntry,
  type ThreadSpot,
  type TreeState,
} from "./tree-wire";

/*
 * A thread the owner drags keeps the spot it was put in, and every other thread sorts around it.
 * Folders keep the hand order they always have, so they cut a container's threads into runs: the
 * threads above the first folder, and those below each folder. A spot is a position in one run.
 * Pinned threads come before everything and are no part of this.
 */

type Spots = TreeState["treeSpots"];

/** The threads between two folders. `below` is the folder above them; null is the top. */
interface Run {
  below: string | null;
  threads: string[];
}

function runsOf(entries: readonly string[]): Run[] {
  let run: Run = { below: null, threads: [] };
  const runs = [run];
  for (const entry of entries) {
    const folderId = parseTreeFolderEntry(entry);
    if (folderId === null) run.threads.push(entry);
    else {
      run = { below: folderId, threads: [] };
      runs.push(run);
    }
  }
  return runs;
}

/**
 * A placed thread's position in the run it stands in, or undefined for a thread that sorts. A
 * folder put in, moved or taken away changes the runs without touching the spots; the saved order
 * then still says where the thread stands.
 */
function spotIn(input: {
  spots: Spots;
  container: string;
  run: Run;
  index: number;
}): number | undefined {
  const { spots, container, run, index } = input;
  const entry = run.threads[index]!;
  const spot = Object.hasOwn(spots, entry) ? spots[entry] : undefined;
  if (spot?.container !== container) return undefined;
  return spot.below === run.below ? spot.at : index;
}

interface Placed {
  entry: string;
  at: number;
}

/**
 * One run in display order: each placed thread at its spot, the others in the order given. While
 * there are too few threads to reach a spot, its thread comes last.
 */
function aroundSpots(placed: readonly Placed[], loose: readonly string[]): string[] {
  // Two devices can put two threads in one spot; the entry then decides, the same everywhere.
  const waiting = placed.toSorted(
    (left, right) => left.at - right.at || (left.entry < right.entry ? -1 : 1),
  );
  const shown: string[] = [];
  let nextPlaced = 0;
  let nextLoose = 0;
  while (nextPlaced < waiting.length || nextLoose < loose.length) {
    const due = waiting[nextPlaced];
    if (due && (due.at <= shown.length || nextLoose === loose.length)) {
      shown.push(due.entry);
      nextPlaced += 1;
    } else {
      shown.push(loose[nextLoose]!);
      nextLoose += 1;
    }
  }
  return shown;
}

/**
 * One container's unpinned entries with its threads sorted around their spots. The saved order
 * says only where the folders stand, and how many threads sort in each run. A thread it does not
 * mention joins the first run whose threads sort, or the top.
 */
export function sortAroundSpots(input: {
  container: string;
  /** Saved entries in their order, folders the order does not mention last. */
  arranged: readonly string[];
  /** Every unpinned thread of the container, sorted. */
  threads: readonly string[];
  spots: Spots;
}): string[] {
  const { container, threads, spots } = input;
  const settled = new Set<string>();
  const runs = runsOf(input.arranged).map((run) => {
    const placed: Placed[] = [];
    for (const [index, entry] of run.threads.entries()) {
      const at = spotIn({ spots, container, run, index });
      if (at === undefined) continue;
      placed.push({ entry, at });
      settled.add(entry);
    }
    return { below: run.below, placed, room: run.threads.length - placed.length };
  });
  const loose = threads.filter((entry) => !settled.has(entry));
  const joined = runs.find((run) => run.room > 0) ?? runs[0]!;
  joined.room += loose.length - runs.reduce((total, run) => total + run.room, 0);
  const entries: string[] = [];
  let taken = 0;
  for (const run of runs) {
    if (run.below !== null) entries.push(treeFolderEntry(run.below));
    for (const entry of aroundSpots(run.placed, loose.slice(taken, taken + run.room)))
      entries.push(entry);
    taken += run.room;
  }
  return entries;
}

/**
 * The spots a dropped thread changes: its own, and those of placed threads it lands on, each
 * pushed down by one. Every other placed thread keeps its spot.
 */
export function spotsAfterDrop(input: {
  container: string;
  entry: string;
  /** The container's unpinned entries as drawn, with the dropped thread where it landed. */
  entries: readonly string[];
  /** The position to give the dropped thread, when it is not simply where it landed. */
  at: number | undefined;
  spots: Spots;
}): Record<string, ThreadSpot> {
  const { container, entry, spots } = input;
  const run = runsOf(input.entries).find((candidate) => candidate.threads.includes(entry));
  if (!run) return {};
  const landed = run.threads.indexOf(entry);
  const changed: Record<string, ThreadSpot> = {};
  let taken = -1;
  for (let index = 0; index < landed; index += 1) {
    taken = Math.max(taken, spotIn({ spots, container, run, index }) ?? -1);
  }
  taken = Math.max(input.at ?? landed, taken + 1);
  changed[entry] = { container, below: run.below, at: taken };
  for (let index = landed + 1; index < run.threads.length; index += 1) {
    const at = spotIn({ spots, container, run, index });
    if (at === undefined) continue;
    if (at > taken) break;
    taken += 1;
    changed[run.threads[index]!] = { container, below: run.below, at: taken };
  }
  return changed;
}

/** The first unpinned thread that sorts, which another one joins; undefined when none does. */
export function firstSortedThread(input: {
  container: string;
  entries: readonly string[];
  spots: Spots;
}): string | undefined {
  return input.entries.find(
    (entry) =>
      parseTreeFolderEntry(entry) === null && input.spots[entry]?.container !== input.container,
  );
}

/**
 * The entry a spot stands before: the thread that is there now or, with too few threads to reach
 * it, the folder that ends its run. Null is the end of the container.
 */
export function entryAtSpot(entries: readonly string[], spot: ThreadSpot): string | null {
  const runs = runsOf(entries);
  const index = Math.max(
    0,
    runs.findIndex((run) => run.below === spot.below),
  );
  const next = runs[index + 1];
  const end = next && next.below !== null ? treeFolderEntry(next.below) : null;
  return runs[index]!.threads[spot.at] ?? end;
}
