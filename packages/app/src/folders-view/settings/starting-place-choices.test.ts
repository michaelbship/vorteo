import { describe, expect, it } from "vitest";
import { startingPlaceChoices, startingPlaceSaveState } from "./starting-place-choices";

function entry(workspaceDirectory: string, workspaceDirectoryLabel: string) {
  return { serverId: "demo", workspaceDirectory, workspaceDirectoryLabel };
}

describe("startingPlaceChoices", () => {
  it("offers None first, then each distinct directory with the place dialog's labels", () => {
    const choices = startingPlaceChoices(
      [
        entry("/redwood/oak", "oak-st-kitchen"),
        entry("/redwood/elm", "elm-ave-bathroom"),
        entry("/redwood/oak", "oak-st-kitchen"),
      ],
      "None",
    );
    expect(choices).toEqual([
      { path: null, label: "None" },
      { path: "/redwood/elm", label: "elm-ave-bathroom" },
      { path: "/redwood/oak", label: "oak-st-kitchen" },
    ]);
  });

  it("S1: does not offer a Space reported without a directory", () => {
    expect(startingPlaceChoices([entry("", "")], "None")).toEqual([{ path: null, label: "None" }]);
  });

  it("shows the path for a blank label, and tells apart two directories under one label", () => {
    const choices = startingPlaceChoices(
      [entry("/srv/a/main", "main"), entry("/srv/b/main", "main"), entry("/srv/c", " ")],
      "None",
    );
    expect(choices.map((choice) => choice.label)).toEqual([
      "None",
      "/srv/c",
      "main · /srv/a/main",
      "main · /srv/b/main",
    ]);
  });

  it("still lists a stored place that is no longer among the directories", () => {
    expect(startingPlaceChoices([], "None", "/projects/archived")).toEqual([
      { path: null, label: "None" },
      { path: "/projects/archived", label: "/projects/archived" },
    ]);
  });
});

describe("startingPlaceSaveState", () => {
  it("is not saved when the answered sidebar holds another place, and waits until then", () => {
    expect(startingPlaceSaveState({ status: "syncing", stored: "/a", chosen: "/a" })).toBe(
      "waiting",
    );
    expect(startingPlaceSaveState({ status: "pending", stored: "/a", chosen: "/a" })).toBe(
      "waiting",
    );
    expect(startingPlaceSaveState({ status: "synced", stored: null, chosen: "/a" })).toBe(
      "not-saved",
    );
    expect(startingPlaceSaveState({ status: "synced", stored: "/a", chosen: "/a" })).toBe("saved");
  });
});
