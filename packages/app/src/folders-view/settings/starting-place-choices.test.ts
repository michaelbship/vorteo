import { expect, it } from "vitest";
import { startingPlaceChoices } from "./starting-place-choices";

function entry(workspaceDirectory: string, workspaceDirectoryLabel: string) {
  return { serverId: "demo", workspaceDirectory, workspaceDirectoryLabel };
}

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
