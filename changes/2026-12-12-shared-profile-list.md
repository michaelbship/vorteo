### Features

- Added version 2 profiles. A profile can list several acceptable models in order, and each model keeps its own permissions, effort and speed. The version 1 fields mirror the first model, and the per-provider groups carry each profile's first model whose provider matches its ID, which is what older readers launch.
- An installation now keeps one shared profile list for every account. The coordinator builds it once from the per-provider profiles, keeps every profile's ID and settings, and stores it in its own file, `shared-profiles/library.json`, next to the shared profiles. IDs recorded by older threads and callers still resolve.
- Daemons that ask for the list receive it with installation admission and hold it in memory only. A launch by an earlier profile ID that the per-provider lookup no longer knows resolves through the list.
- Apps that read the list can save it. A save writes the list and rewrites the per-provider profiles from it in one revision, so older daemons and apps keep launching the same models. If an older app saves in between, the newer save fails with a revision conflict instead of overwriting it. Saves from older apps merge back into the list, so a profile's further models, the list order and the default survive.

### Fixes

- A shared profile list this build cannot read (a list from a later version, or a damaged file) no longer stops the coordinator. It starts with the per-provider profiles, leaves the file exactly as it is, logs one warning naming the file, and refuses a list save with `code: "profile_list_unavailable"`. Per-provider edits still save. Restoring the file and restarting brings the list back with those edits adopted.
- A profile save that saving again cannot fix (a worker team or worker account that an older environment cannot run, uncapped workers, or removing a profile an earlier ID still uses) answers 400 with the reason and `code: "profile_sharing_refused"`. 409 means only that the profiles changed since they were read.
- A list save is refused, with the profile named, when a profile has an empty name, an ID with a malformed `%` escape, an unknown provider type, or the same model twice. A list save whose second file write fails puts the list back as it was.
- An older app's change of the default profile is no longer undone by the next save from a newer app.
- A shared profile that names no model stays "inherit" in the list, even when its provider's settings name a default model. A model the owner pins is kept even when it equals the provider's default model.
- The first creation of the list logs what it could not carry over, once, and keeps the record in `shared-profiles/migration-issues/`.

### Known limitations

- older-app-edits-win: an older app's save replaces every field it can see, including the model older readers launch. To close: retire the per-provider editors after the compatibility window.
- legacy-sees-one-model: older readers see only a profile's first model from the provider in its ID. To close: retire older readers.
- profile-provider-fixed-by-id: a profile must keep at least one model from the provider in its ID, because IDs stay unchanged.
- daemon-library-in-memory: daemons fetch the list with each launch and have no list outside an installation, because an older daemon refuses unknown keys in `config.json`.
- library-after-legacy: launches consult the list only when the per-provider lookup finds nothing. Both hold the same model for every ID older readers know. To close: a profile resolver reads the list first.
- library-shares-revision: an edit only to the list bumps the shared revision and re-sends unchanged profiles to daemons, because one revision is what makes a concurrent older-app save conflict.
- first-session-profile: nothing yet reads the list's default to preselect a profile in a new thread.
- default-by-list-order: with several per-provider defaults and no overall one, the stored order of the provider groups decides. The choice is recorded as `default-chosen-by-order`.
- legacy-override-dropped: an old account-bound ID that pinned its own model resolves to its workflow's model; the case is recorded by ID.
- profile-list-unavailable-no-settings-notice: only the coordinator log says the list is unavailable.
- profile-save-half-applied: if the coordinator stops between the two writes of a list save, the list keeps that save's further models and order while the groups do not.

## Maintenance review

Protocol (`agent-profile.ts`, new `profile-library-migration.ts`, optional `profileLibrary` fields on the profile snapshot and admission, a `profileLibrary` daemon feature flag), coordinator profile storage and routes, and the daemon's profile resolution. Gated by `COMPAT(profileLibrary)`, documented in `docs/protocol-compatibility.md`: a daemon query flag on admission, the `X-Vorteo-Profile-Library: 1` owner header on the profile routes and a new owner-only `PUT /api/installation/owner/profiles/library`. Older daemons and apps receive exactly what they did before; the daemon never writes the list to its config file, and older coordinators never read `library.json`. Migration, rollback and unreadable-list tests come with the change. The feature inventory gains a "One shared profile list" entry. README overview and onboarding are unchanged.
