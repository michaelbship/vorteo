### Fixes

- The folder sidebar's tidy is offered only when every configured daemon is online and fully loaded, the sidebar's Host is online, at least one daemon is set up and no other tidy or Undo is still settling. When a configured daemon is offline and tidy would otherwise have folders to offer, the folder list says which daemon it waits for: "Tidy waits for {names} to come online."
- The move dialog closes when its thread is archived or gone, and the new-folder dialog closes when its parent folder is removed. The preferred-place list, and the Starting place card, skip Spaces with no directory, and the list names the daemon when two share a label.

## Maintenance review

`list/controls-model.ts` holds the pure readiness, place and dialog checks; `tidyBlock` says why tidy cannot decide, and `TidyWaitsLine` draws the waits line. There is one `placeDirectories`, this one: `list/place-directories.ts` is deleted, and the Starting place card's choices use it in place of the card's own guard. Two folder sidebar inventory entries name the new rules, with the known limit. README overview and onboarding are unchanged because the folder sidebar is not mounted yet.
