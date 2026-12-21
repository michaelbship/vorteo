import { expect, it } from "vitest";
import type { TidyPlan, TidyUndo, TidyUndoFolder } from "@/folders-view/model/tidy";
import { readTreeState, type ThreadRef, type TreePatch } from "@/folders-view/model/tree-wire";
import {
  applyTidy,
  commitTidyPatches,
  settleTidyUndo,
  undoTidy,
  type TidyAnswer,
  type TidyEffects,
} from "./tidy-run";

const AT = "2026-12-20T00:00:00.000Z";
const CABINETS: ThreadRef = { serverId: "host", threadId: "cabinets" };
const GROUT: ThreadRef = { serverId: "host", threadId: "grout" };

function undoFolder(id: string, thread: ThreadRef, title: TidyUndoFolder["title"]): TidyUndoFolder {
  return {
    folder: { id, name: id, parentId: null, createdAt: AT },
    thread,
    pinned: false,
    collapsed: false,
    place: null,
    before: undefined,
    title,
  };
}

function recordingEffects(failing: ReadonlySet<string> = new Set()) {
  const events: string[] = [];
  const effects: TidyEffects = {
    commit(patch) {
      const folders = Object.keys(patch.treeFolders ?? {});
      events.push(
        folders.length > 0
          ? `commit ${folders.join(",")}`
          : `arrange ${Object.keys(patch.treeOrder ?? {}).join(",")}`,
      );
    },
    async setTitle(thread, title) {
      events.push(`title ${thread.threadId} ${title}`);
      if (failing.has(thread.threadId)) throw new Error("Daemon offline");
    },
  };
  return { events, effects };
}

/** The Host has answered; the folders named here are still stored, as when it kept them. */
function answeredKeeping(...kept: string[]): TidyAnswer {
  return {
    answered: Promise.resolve(),
    isStored: (folderId) => kept.includes(folderId),
    stillWanted: () => true,
  };
}

const FOLD: TreePatch = { treeFolders: { kitchen: null, bathroom: null } };
const ARRANGE_KITCHEN: TreePatch = { treeOrder: { "folder:kitchen": ["thread:host:cabinets"] } };
const ARRANGE_BATHROOM: TreePatch = { treeOrder: { "folder:bathroom": ["thread:host:grout"] } };
const PLAN: TidyPlan = {
  patches: [ARRANGE_KITCHEN, ARRANGE_BATHROOM, FOLD],
  titles: [
    { thread: CABINETS, title: "Oak St Kitchen" },
    { thread: GROUT, title: "Elm Ave Bathroom" },
  ],
  skipped: [],
  undo: {
    at: AT,
    folders: [undoFolder("kitchen", CABINETS, null), undoFolder("bathroom", GROUT, null)],
  },
};

it("commits the arrangements and the fold before any title is written", async () => {
  const { events, effects } = recordingEffects();
  const outcome = await applyTidy(PLAN, effects, answeredKeeping());
  expect(outcome).toMatchObject({ folded: 2, kept: 0, titleFailures: [] });
  expect(events).toEqual([
    "arrange folder:kitchen",
    "arrange folder:bathroom",
    "commit kitchen,bathroom",
    "title cabinets Oak St Kitchen",
    "title grout Elm Ave Bathroom",
  ]);
});

it("commits a plan's patches in their order", () => {
  const committed: TreePatch[] = [];
  commitTidyPatches(PLAN.patches, (patch) => committed.push(patch));
  expect(committed).toEqual([ARRANGE_KITCHEN, ARRANGE_BATHROOM, FOLD]);
});

it("reports a title that fails and still writes the rest", async () => {
  const { events, effects } = recordingEffects(new Set(["cabinets"]));
  const result = await applyTidy(PLAN, effects, answeredKeeping());
  expect(result.titleFailures).toEqual([CABINETS]);
  expect(events).toContain("title grout Elm Ave Bathroom");
});

it("leaves a title alone on undo when the thread was renamed after the tidy", async () => {
  const { events, effects } = recordingEffects();
  const undo: TidyUndo = {
    at: AT,
    folders: [
      undoFolder("kitchen", CABINETS, {
        previous: "Cabinet measurements",
        tidied: "Oak St Kitchen",
      }),
      undoFolder("bathroom", GROUT, { previous: "Tile grout colors", tidied: "Elm Ave Bathroom" }),
    ],
  };
  const result = await undoTidy({
    state: readTreeState({}),
    undo,
    currentTitle: (thread) =>
      thread.threadId === "cabinets" ? "Island lighting layout" : "Elm Ave Bathroom",
    editId: "undo-edit",
    effects,
  });
  expect(result.restored).toBe(2);
  expect(events[0]).toBe("commit kitchen,bathroom");
  expect(events.filter((event) => event.startsWith("title"))).toEqual([
    "title grout Tile grout colors",
  ]);
});

it("does nothing for a plan with no fold and no titles", async () => {
  const { events, effects } = recordingEffects();
  const empty: TidyPlan = { patches: [], titles: [], skipped: [], undo: { at: AT, folders: [] } };
  const outcome = await applyTidy(empty, effects, answeredKeeping());
  expect(outcome).toMatchObject({ folded: 0, kept: 0, titleFailures: [] });
  expect(events).toEqual([]);
});

it("H1: counts a fold the Host refused as kept and leaves it out of the undo record", () => {
  const stored = new Set(["bathroom"]);
  const settled = settleTidyUndo(PLAN.undo, (folderId) => stored.has(folderId));
  expect(settled.kept).toBe(1);
  expect(settled.undo.folders.map(({ folder }) => folder.id)).toEqual(["kitchen"]);
});

it("S1: renames no thread whose fold the Host refused, and keeps only the taken folds to undo", async () => {
  const { events, effects } = recordingEffects();
  const outcome = await applyTidy(PLAN, effects, answeredKeeping("bathroom"));
  expect(events.filter((event) => event.startsWith("title"))).toEqual([
    "title cabinets Oak St Kitchen",
  ]);
  expect(outcome.kept).toBe(1);
  expect(outcome.undo.folders.map(({ folder }) => folder.id)).toEqual(["kitchen"]);
});
