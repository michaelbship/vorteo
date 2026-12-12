### Fixes

- A shared profile list this build cannot read (a list from a later version, or a damaged file) no longer stops the coordinator. It starts with the per-provider profiles, leaves the file exactly as it is, logs one warning naming the file, and refuses a list save with a clear sentence (`code: "profile_list_unavailable"`). Per-provider edits still save. Restore the file and restart Vorteo: the list comes back with those edits adopted.
- A profile save that saving again cannot fix (a worker team or worker account that an older environment cannot run, uncapped workers, or removing a profile an earlier id still uses) now answers 400 with the reason and `code: "profile_sharing_refused"`. 409 now means only that the profiles changed since they were read.
- An older app's change of the default profile is no longer undone by the next save from a newer app.
- A list save is refused, with the profile named, when a profile has an empty name, an id with a malformed `%` escape (previously a server error), an unknown provider type, or the same model twice.
- A list save whose second file write fails puts the list back as it was, instead of keeping half the save.
- The first creation of the profile list logs what it could not carry over, once, and keeps the record in `shared-profiles/migration-issues/`.

### Known limitations

- `KNOWN-LIMITATION(profile-list-unavailable-no-settings-notice)`: only the coordinator log says the list is unavailable; Settings shows the per-provider profiles without saying why.
- `KNOWN-LIMITATION(profile-save-half-applied)`: if the coordinator stops between the two writes of a list save, the list keeps that save's further models and order while the groups do not. Closing it needs a revision stamp in the list (a `ProfileLibrarySchema` change).
- `KNOWN-LIMITATION(hidden-local-profiles)` was corrected: the coordinator does not see daemon-local profiles, so it does not report them; they stay in each environment's `config.json` and in the import backups.

## Maintenance review

Coordinator profile storage and routes only, plus `docs/protocol-compatibility.md` (new `COMPAT(profileLibrary)` section). Nothing new is stored in shared-settings state or the daemon config; the new `shared-profiles/migration-issues/` records are ignored by older builds. The feature inventory, README overview and onboarding are unchanged.
