### Features

- Settings > Profiles shows one list for every provider, split into multi-model and single-model profiles, with the default marked. Opening a profile shows its models in order: reorder them, remove one, add a new model or copy one from another profile, and set each model's permissions and speed. Name, instructions, workers and where the profile is available belong to the whole profile. Make default sets the shared default. Coordinators without the shared list keep today's per-provider profile settings.
- A save made elsewhere in between, for example by an older app, keeps the owner's unsaved edit and asks to save again, which applies it on top of the newer list.

### Known limitations

- details-edit-first-model: "Edit details" opens today's profile page, whose model section edits the first model. Accepted because it reuses the tested form. To close: a details-only scope for the page.
- models-reorder-buttons: models reorder with Up and Down, not drag. Accepted because buttons work with a keyboard, a screen reader and on a phone. To close: use the shared DraggableList.
- demo-library-always: the in-browser demo returns the shared list without the request header. Accepted because the demo is a current app. To close: pass headers into demo routes.
- profile-provider-fixed-by-id: the editor keeps at least one model from the provider in a shared profile's id and says why. To close: record such a move as an alias once older readers are retired.

### Test notes

- The test theme stub gains `palette.zinc[600]` (read by the dropdown) and two red shades, the same lines the account-order branch adds, so the two merge cleanly.
- The walkthrough replaces the reused profile page and per-provider section with stand-ins, because they load the profile glyph, whose icons the shared lucide test stub lacks.
- New unit tests cover the list edits and the save requests (15 tests). The browser walkthrough runs against the in-browser demo backend, not a live coordinator.

## Maintenance review

The editor reads and saves the shared list only through the owner routes that send the profile-list header, and falls back to the per-provider section when a coordinator does not return the list. Saves send the whole list with the revision read, so the server's revision check decides conflicts.
