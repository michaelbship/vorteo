import type { FolderSidebarActions } from "@/folders-view/model/actions";
import { describe, expect, it } from "vitest";
import { checkMove, moveDestinations, prepareMove, settleMove } from "./move-policy";

const tree = {
  treeFolders: {
    kitchen: { id: "kitchen", name: "Oak St Kitchen", parentId: null, createdAt: "" },
    cabinet: { id: "cabinet", name: "Cabinet", parentId: "kitchen", createdAt: "" },
    bath: { id: "bath", name: "Elm Ave Bathroom", parentId: null, createdAt: "" },
    deck: { id: "deck", name: "Birch Deck & Patio", parentId: null, createdAt: "" },
    loft: { id: "loft", name: "Loft", parentId: null, createdAt: "" },
  },
  treeArchived: { deck: { at: "", threads: [] } },
};
const parents = new Map<string, string | null>([
  ["kitchen", null],
  ["cabinet", "kitchen"],
  ["bath", null],
]);
const thread = { kind: "thread" } as const;
const threadRef = { serverId: "daemon", threadId: "thread" };

const kitchen = { kind: "folder", folderId: "kitchen" } as const;

function order(id: string | null): readonly string[] {
  if (id === null)
    return ["thread:daemon:task", "folder:kitchen", "folder:bath", "folder:deck", "folder:loft"];
  return id === "kitchen" ? ["folder:cabinet"] : [];
}

describe("folder move policy", () => {
  it("V1a records the explicit choice when a thread already shows in the folder", async () => {
    const writes: Parameters<FolderSidebarActions["moveThread"]>[0][] = [];
    const actions: Pick<FolderSidebarActions, "moveFolder" | "moveThread"> = {
      moveFolder: () => false,
      moveThread(input) {
        writes.push(input);
        return Promise.resolve();
      },
    };
    const plan = prepareMove({
      parents,
      moving: thread,
      from: "kitchen",
      to: "kitchen",
      actions,
      thread: threadRef,
    });
    if (plan.refusal !== null) throw new Error("The explicit choice was refused");
    await expect(plan.apply()).resolves.toBe(true);
    expect(writes).toEqual([{ thread: threadRef, targetFolderId: "kitchen", chosen: true }]);
    expect(plan.undo).toBeNull();
  });

  it("V1b refuses a folder at its current parent without a write", () => {
    const targets: (string | null)[] = [];
    const actions: Pick<FolderSidebarActions, "moveFolder" | "moveThread"> = {
      moveThread: () => null,
      moveFolder({ targetFolderId }) {
        targets.push(targetFolderId);
        return true;
      },
    };
    const moving = { kind: "folder", folderId: "cabinet" } as const;
    expect(
      prepareMove({ parents, moving, from: "kitchen", to: "kitchen", actions, thread: null }),
    ).toEqual({
      refusal: "same-place",
    });
    expect(targets).toEqual([]);
  });

  it.each(["missing", "deck"])("V2 refuses an unavailable destination (%s) first", (target) => {
    expect(checkMove({ parents, moving: thread, from: target, to: target })).toBe("target-gone");
  });

  it("skips a saved folder outside the drawn parents map", () => {
    expect(checkMove({ parents, moving: thread, from: null, to: "loft" })).toBe("target-gone");
    expect(moveDestinations({ tree, parents, order, moving: thread, search: "Loft" })).toEqual([]);
  });

  it("V5 refuses a folder and its descendants as destinations for itself", () => {
    expect(checkMove({ parents, moving: kitchen, from: null, to: "kitchen" })).toBe("into-itself");
    expect(checkMove({ parents, moving: kitchen, from: null, to: "cabinet" })).toBe("into-itself");
    expect(moveDestinations({ tree, parents, order, moving: kitchen, search: "" })).toEqual([
      { folderId: null, name: "Top level", depth: 0 },
      { folderId: "bath", name: "Elm Ave Bathroom", depth: 0 },
    ]);
  });

  it.each([true, false])("V6 moves back to the top and returns %s from undo", async (expected) => {
    const targets: (string | null)[] = [];
    const actions: Pick<FolderSidebarActions, "moveFolder" | "moveThread"> = {
      moveThread: () => null,
      moveFolder({ targetFolderId }) {
        targets.push(targetFolderId);
        return targetFolderId !== null || expected;
      },
    };
    const moving = { kind: "folder", folderId: "bath" } as const;
    const plan = prepareMove({ parents, moving, from: null, to: "kitchen", actions, thread: null });

    if (plan.refusal !== null || plan.undo === null)
      throw new Error("The move unexpectedly refused");
    await expect(plan.apply()).resolves.toBe(true);
    await expect(plan.undo()).resolves.toBe(expected);
    expect(targets).toEqual(["kitchen", null]);
  });

  it("V10 filters by folder name and omits the top level during a search", () => {
    expect(moveDestinations({ tree, parents, order, moving: thread, search: "kit" })).toEqual([
      { folderId: "kitchen", name: "Oak St Kitchen", depth: 0 },
    ]);
  });
});

describe("settleMove", () => {
  it.each([
    [null, false],
    [false, false],
    [true, true],
  ])("settles the synchronous outcome %s to %s", async (result, expected) => {
    await expect(settleMove(result)).resolves.toBe(expected);
  });

  it("accepts a fulfilled thread move", async () => {
    await expect(settleMove(Promise.resolve())).resolves.toBe(true);
  });

  it("refuses a rejected thread move", async () => {
    await expect(settleMove(Promise.reject(new Error("Disconnected")))).resolves.toBe(false);
  });
});
