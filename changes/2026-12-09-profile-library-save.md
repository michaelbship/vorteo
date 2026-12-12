### Features

- Apps that read the shared profile list can now save it. A save writes the list and rewrites the per-provider profiles from it in one revision, so older daemons and apps keep launching the same models. If an older app saves in between, the newer save fails with a revision conflict instead of overwriting it. Re-reading and saving again keeps both edits.

### Known limitations

These cover the version 2 profile commits so far: migration, storage and this save path.

- older-app-edits-win: an older app's save replaces every field it can see, including the model older readers launch. Accepted because that save is the owner's latest intent. To close: retire the per-provider editors after the compatibility window.
- legacy-sees-one-model: older readers see only a profile's first model from the provider in its ID. Accepted because they cannot run ordered models. To close: retire older readers.
- profile-provider-fixed-by-id: a profile must keep at least one model from the provider in its ID. Accepted because IDs stay unchanged. To close: record such a move as an alias once older readers are retired.
- daemon-library-in-memory: daemons fetch the list with each launch, keep it only for that launch, and have no list outside an installation. Accepted because an older daemon refuses unknown keys in config.json. To close: cache it in a separate daemon-owned file once rollback past this release is unsupported.
- library-after-legacy: launches consult the list only when the per-provider lookup finds nothing. Accepted because both hold the same model for every ID older readers know. To close: the profile resolver reads the list first.
- library-shares-revision: an edit only to the list (more models, order, the default) bumps the shared revision and re-sends unchanged profiles to daemons. Accepted because one revision is what makes a concurrent older-app save conflict. To close: give the list its own revision once older apps are retired.
- first-session-profile: nothing yet preselects an account or profile for a brand-new installation with no last-used profile. Michael decided (10 December) that it starts on the first account in his account order, on its default model and settings, but that is not wired yet. Accepted because the new-thread wiring is a later step of this work. To close: wire it in the new-thread list, and let Send accept account defaults without a saved profile.
- default-by-list-order: with several per-provider defaults and no overall one, the stored order of the provider groups decides. Accepted because Michael confirmed the result, Fable H. To close: ask the owner when the list is first created.
- legacy-override-dropped and hidden-local-profiles: an old account-bound ID that pinned its own model resolves to its workflow's model, and local profiles that installation-managed preferences already hide are not migrated. Both are reported by ID. Accepted because neither occurs on Michael's installation. To close: carry them over if one appears.

### Test notes

- `persisted-config.test.ts` › "refuses a competing exported writer in a separate process" fails inside the test guard's sandbox. It fails the same way on the untouched base commit.
- Server and app typechecks need the server package's built output present in the worktree. They pass once it is copied in.
- On Vorteo Rapid (Linux), 14 tests in `execution-installation` fail the same way on the base commit without this change: socket paths too long for the scratch home, no read access to system state files, and Linux process and systemd inspection. One more test (`recovery activation CLI … known`) timed out once under load in the full run and passes when run alone.

## Maintenance review

The new save route is used only by clients that send the profile-list header. A save that changes nothing changes nothing on disk. Each profile still appears to older readers as one workflow under the provider in its ID. Agents have no front door to the save route: like the other profile writes, it is listed as an owner-only route under the account-credentials exclusion.
