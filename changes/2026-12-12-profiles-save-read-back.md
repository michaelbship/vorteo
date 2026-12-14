### Fixes

- A profile list save whose undo also fails can no longer lose the last confirmed fallback model. The pending record now also keeps the last confirmed groups and list, and after any failed write the coordinator reads both files back instead of assuming what the write left: both holding the previous state is "nothing saved", and anything other than the save or the previous state is "unfinished". An unfinished save is settled at the next start, save or synchronization pass from the groups actually on disk, and its record is cleared only once `library.json` holds the matching list.

### Known limitations

- unfinished-save-then-rollback: two failed writes in one save (the save answers "unfinished") followed by a rollback edit from a coordinator before the list can leave that unfinished save's list in place and drop a confirmed fallback model; the owner adds it back in Settings › Profiles. A stop between a list save's groups and list writes followed by a rollback edit can likewise leave that unanswered save half applied. Both need a three-way reconcile to close.

## Maintenance review

Review round 5 for profile-save durability: the list save and its recovery in the coordinator profile service, and the `COMPAT(profileLibrary)` paragraph. The pending record gains an optional `previous` field; records from earlier builds still read. No wire changes. Tests: two rows added to the failure-point table in `profiles/library.test.ts` (a list that landed then failed with a failed restore, and a groups restore that landed then failed), both failing before this change; every row now also checks that the live and restarted revisions and models agree, before and after a synchronization pass. README overview and onboarding are unchanged.
