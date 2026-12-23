import type { FolderSidebarActions } from "@/folders-view/model/actions";
import { describe, expect, it } from "vitest";
import {
  checkMove,
  moveDestinations,
  prepareMove,
  settleMove,
  submitPreparedMove,
} from "./move-policy";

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
const topLevelName = "Top level";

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
      place: () => "kitchen",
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
      prepareMove({
        parents,
        moving,
        from: "kitchen",
        to: "kitchen",
        actions,
        thread: null,
        place: () => "kitchen",
      }),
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
    expect(
      moveDestinations({ tree, parents, order, moving: thread, search: "Loft", topLevelName }),
    ).toEqual([]);
  });

  it("V5 refuses a folder and its descendants as destinations for itself", () => {
    expect(checkMove({ parents, moving: kitchen, from: null, to: "kitchen" })).toBe("into-itself");
    expect(checkMove({ parents, moving: kitchen, from: null, to: "cabinet" })).toBe("into-itself");
    expect(
      moveDestinations({ tree, parents, order, moving: kitchen, search: "", topLevelName }),
    ).toEqual([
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
    let place: string | null = null;
    const plan = prepareMove({
      parents,
      moving,
      from: null,
      to: "kitchen",
      actions,
      thread: null,
      place: () => place,
    });

    if (plan.refusal !== null || plan.undo === null)
      throw new Error("The move unexpectedly refused");
    await expect(plan.apply()).resolves.toBe(true);
    place = "kitchen";
    await expect(plan.undo()).resolves.toBe(expected);
    expect(targets).toEqual(["kitchen", null]);
  });

  it("V10 filters by folder name and leaves out the top level when its name does not match", () => {
    expect(
      moveDestinations({ tree, parents, order, moving: thread, search: "kit", topLevelName }),
    ).toEqual([{ folderId: "kitchen", name: "Oak St Kitchen", depth: 0 }]);
  });

  it("V11 matches the top level by its shown name and ignores spaces around the search", () => {
    expect(
      moveDestinations({ tree, parents, order, moving: thread, search: " top ", topLevelName }),
    ).toEqual([{ folderId: null, name: "Top level", depth: 0 }]);
    expect(
      moveDestinations({ tree, parents, order, moving: thread, search: " ", topLevelName }),
    ).toHaveLength(4);
  });
});

describe("Undo of a move", () => {
  function folderMove(place: () => string | null | undefined) {
    const targets: (string | null)[] = [];
    const actions: Pick<FolderSidebarActions, "moveFolder" | "moveThread"> = {
      moveThread: () => null,
      moveFolder({ targetFolderId }) {
        targets.push(targetFolderId);
        return true;
      },
    };
    const moving = { kind: "folder", folderId: "bath" } as const;
    const plan = prepareMove({
      parents,
      moving,
      from: null,
      to: "kitchen",
      actions,
      thread: null,
      place,
    });
    if (plan.refusal !== null || plan.undo === null) throw new Error("The move was refused");
    return { plan, undo: plan.undo, targets };
  }

  it("V12 does nothing and says so when the entry has moved on since", async () => {
    let place: string | null = null;
    const { plan, undo, targets } = folderMove(() => place);
    await plan.apply();
    place = "loft";
    await expect(undo()).resolves.toBe(false);
    expect(targets).toEqual(["kitchen"]);
  });

  it("V13 does nothing and says so when the entry is gone", async () => {
    let place: string | null | undefined = null;
    const { plan, undo, targets } = folderMove(() => place);
    await plan.apply();
    place = undefined;
    await expect(undo()).resolves.toBe(false);
    expect(targets).toEqual(["kitchen"]);
  });

  it("V14 still moves back while this device has not yet heard of its own move", async () => {
    const { plan, undo, targets } = folderMove(() => null);
    await plan.apply();
    await expect(undo()).resolves.toBe(true);
    expect(targets).toEqual(["kitchen", null]);
  });

  it("V17 a thread filed by rule, with no label before, moves back before its new label is heard", async () => {
    const writes: (string | null)[] = [];
    const actions: Pick<FolderSidebarActions, "moveFolder" | "moveThread"> = {
      moveFolder: () => false,
      moveThread({ targetFolderId }) {
        writes.push(targetFolderId);
        return Promise.resolve();
      },
    };
    const plan = prepareMove({
      parents,
      moving: thread,
      from: "bath",
      to: "kitchen",
      actions,
      thread: threadRef,
      place: () => undefined,
    });
    if (plan.refusal !== null || plan.undo === null) throw new Error("The move was refused");
    await plan.apply();
    await expect(plan.undo()).resolves.toBe(true);
    expect(writes).toEqual(["kitchen", "bath"]);
  });
});

describe("submitting a move from the picker", () => {
  function effects(open: () => boolean) {
    const calls: string[] = [];
    return {
      calls,
      effects: {
        isOpen: open,
        showError: (words: string) => calls.push(`error ${words}`),
        setPending: (pending: boolean) => calls.push(`pending ${pending}`),
        onMoved: () => calls.push("moved"),
        onClose: () => calls.push("close"),
      },
    };
  }
  function slowPlan() {
    let finish: (moved: boolean) => void = () => {};
    const done = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const plan = {
      refusal: null,
      apply: () => done,
      undo: () => Promise.resolve(true),
    } as const;
    return { plan, finish };
  }

  it("V15 a picker closed before the move settles calls nothing afterwards; an open one reports and closes once", async () => {
    let open = true;
    const { calls, effects: port } = effects(() => open);
    const { plan, finish } = slowPlan();
    const submitted = submitPreparedMove(plan, port);
    open = false;
    finish(true);
    await submitted;
    expect(calls).toEqual(["pending true"]);

    const stillOpen = effects(() => true);
    const second = slowPlan();
    const reported = submitPreparedMove(second.plan, stillOpen.effects);
    second.finish(true);
    await reported;
    expect(stillOpen.calls).toEqual(["pending true", "pending false", "moved", "close"]);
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
