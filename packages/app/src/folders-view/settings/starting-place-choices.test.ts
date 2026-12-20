import { expect, it } from "vitest";
import { startingPlaceChoices } from "./starting-place-choices";

it("offers None first, then each distinct directory by label", () => {
  const choices = startingPlaceChoices(
    [
      { workspaceDirectory: "/redwood/oak", worktreeSlug: "oak-st-kitchen" },
      { workspaceDirectory: "/redwood/elm", worktreeSlug: "elm-ave-bathroom" },
      { workspaceDirectory: "/redwood/oak", worktreeSlug: "oak-st-kitchen" },
      { workspaceDirectory: "" },
    ],
    "None",
  );
  expect(choices).toEqual([
    { path: null, label: "None" },
    { path: "/redwood/elm", label: "elm-ave-bathroom" },
    { path: "/redwood/oak", label: "oak-st-kitchen" },
  ]);
});
