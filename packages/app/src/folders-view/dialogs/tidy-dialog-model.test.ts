import { describe, expect, it } from "vitest";
import type { TidyCandidate } from "@/folders-view/model/tidy";
import {
  afterTidy,
  afterTidyAnswer,
  canApplyTidy,
  initialTidyState,
  namePlaceholder,
  shownName,
  tidyBlockedReason,
  tidyChoices,
} from "./tidy-dialog-model";

const kitchen: TidyCandidate = {
  folderId: "kitchen",
  folderName: "Oak St Kitchen",
  thread: { serverId: "demo", threadId: "cabinet" },
  threadTitle: "Cabinet measurements",
  sameName: false,
};

const bath: TidyCandidate = {
  folderId: "bath",
  folderName: "Elm Ave Bathroom",
  thread: { serverId: "demo", threadId: "grout" },
  threadTitle: "Tile grout colors",
  sameName: false,
};

const deck: TidyCandidate = {
  folderId: "deck",
  folderName: "Birch Deck & Patio",
  thread: { serverId: "demo", threadId: "boards" },
  threadTitle: "Board spacing",
  sameName: false,
};

const at = "2026-12-19T00:00:00Z";

describe("tidy dialog choices", () => {
  it("keeps an unticked row out of the tidy plan", () => {
    const state = initialTidyState([kitchen]);
    state.keep.add(kitchen.folderId);
    expect(tidyChoices(state, at).keep).toEqual(new Set([kitchen.folderId]));
  });

  it("uses the typed name even after the naming switch changes", () => {
    const state = initialTidyState([kitchen]);
    state.names[kitchen.folderId] = "Cabinet dimensions";
    expect(shownName(kitchen, state)).toBe("Cabinet dimensions");
    state.naming = "thread";
    expect(shownName(kitchen, state)).toBe("Cabinet dimensions");
  });

  it("uses the thread title when the thread choice is selected and there is no typed name", () => {
    const state = initialTidyState([kitchen]);
    expect(shownName(kitchen, state)).toBe("Oak St Kitchen");
    state.naming = "thread";
    expect(shownName(kitchen, state)).toBe("Cabinet measurements");
  });

  it("keeps an untouched title unset when the thread has no title", () => {
    const untitled = { ...kitchen, threadTitle: null };
    const state = initialTidyState([untitled]);
    state.naming = "thread";
    expect(shownName(untitled, state)).toBeNull();
    expect(tidyChoices(state, at).names).toEqual({});
  });

  it("passes the candidate list from the moment the dialog opened", () => {
    const listed = [kitchen];
    const state = initialTidyState(listed);
    expect(tidyChoices(state, at)).toEqual({
      listed,
      naming: "folder",
      names: {},
      keep: new Set(),
      at,
    });
    expect(tidyChoices(state, at).listed).toBe(listed);
  });
});

describe("the tidy dialog after a tidy that skipped rows", () => {
  it("T1 lists no folded row again, and shows the skipped rows as they are now", () => {
    const state = initialTidyState([kitchen, bath, deck]);
    const renamedBath = { ...bath, folderName: "Elm Ave Bath" };
    const next = afterTidy(
      state,
      { skipped: [{ folderId: "bath", folderName: bath.folderName, reason: "changed" }] },
      [kitchen, renamedBath, deck],
    );
    expect(next.listed).toEqual([renamedBath]);
  });

  it("T2 drops a skipped row that is no longer a folder holding one thread", () => {
    const state = initialTidyState([kitchen, bath]);
    const next = afterTidy(
      state,
      { skipped: [{ folderId: "bath", folderName: bath.folderName, reason: "changed" }] },
      [kitchen],
    );
    expect(next.listed).toEqual([]);
    expect(canApplyTidy(next, true)).toBe(false);
  });

  it("T3 keeps an unticked row listed and unticked", () => {
    const state = initialTidyState([kitchen, deck]);
    state.keep.add("deck");
    const next = afterTidy(state, { skipped: [] }, [kitchen, deck]);
    expect(next.listed).toEqual([deck]);
    expect(next.keep).toEqual(new Set(["deck"]));
  });
});

describe("when the tidy dialog may apply", () => {
  it("T4 a name emptied under Its folder is an error, not a silent rename", () => {
    const state = initialTidyState([kitchen, bath]);
    state.names.kitchen = "  ";
    expect(canApplyTidy(state, true)).toBe(false);
    state.keep.add("kitchen");
    expect(canApplyTidy(state, true)).toBe(true);
  });

  it("T5 a name emptied under Its thread keeps the thread's title, which the empty field shows", () => {
    const state = initialTidyState([kitchen]);
    state.naming = "thread";
    state.names.kitchen = "";
    expect(canApplyTidy(state, true)).toBe(true);
    expect(namePlaceholder(kitchen, state.naming)).toBe("Cabinet measurements");
    expect(namePlaceholder(kitchen, "folder")).toBe("Oak St Kitchen");
  });

  it("T6 nothing ticked, or the list not whole, cannot apply", () => {
    const state = initialTidyState([kitchen]);
    expect(canApplyTidy(state, false)).toBe(false);
    state.keep.add("kitchen");
    expect(canApplyTidy(state, true)).toBe(false);
  });
});

describe("the tidy dialog after it sends a tidy", () => {
  it("J1 closes or shows skipped rows once the tidy started, and stays when another was settling", () => {
    const skippedKitchen = {
      skipped: [{ folderId: "kitchen", folderName: "Oak St Kitchen", reason: "changed" as const }],
    };
    expect(afterTidyAnswer("busy", skippedKitchen)).toBe("stay");
    expect(afterTidyAnswer("busy", { skipped: [] })).toBe("stay");
    expect(afterTidyAnswer("started", skippedKitchen)).toBe("review");
    expect(afterTidyAnswer("started", { skipped: [] })).toBe("close");
  });

  it("J2 names why Tidy cannot decide, not only that lists are loading", () => {
    const label = (serverId: string) => (serverId === "dev" ? "Dev laptop" : serverId);
    expect(tidyBlockedReason({ kind: "running" }, label)).toBe(
      "Tidy waits for the last tidy to settle.",
    );
    expect(tidyBlockedReason({ kind: "daemons-offline", serverIds: ["dev"] }, label)).toBe(
      "Tidy waits for Dev laptop to come online.",
    );
    expect(tidyBlockedReason({ kind: "loading", serverIds: ["dev"] }, label)).toBe(
      "Still loading. Tidy is available when every list has loaded.",
    );
  });
});
