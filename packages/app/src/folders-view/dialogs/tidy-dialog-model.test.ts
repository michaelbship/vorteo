import { describe, expect, it } from "vitest";
import type { TidyCandidate } from "@/folders-view/model/tidy";
import { initialTidyState, shownName, tidyChoices } from "./tidy-dialog-model";

const kitchen: TidyCandidate = {
  folderId: "kitchen",
  folderName: "Oak St Kitchen",
  thread: { serverId: "demo", threadId: "cabinet" },
  threadTitle: "Cabinet measurements",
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
