### Fixes

- A shared profile list save that fails can no longer lose a model after a restart. The save is written to a pending file first; `library.json` keeps the last committed list until the per-provider groups are on disk, and the pending list is adopted at the next start only when the stored groups are the ones it wrote. A save interrupted after its groups were written is completed at the next start.
- An earlier profile ID whose profile an older coordinator merged into another now follows it to that profile, so threads and callers holding it still launch.
- Add profile in Settings › Profiles is locked to the chosen provider, as the per-provider editor's was, so a profile never stores another provider's model or permissions.
- The default profile can be deleted: the first remaining profile becomes the default, or none when it was the last, so the list can go back to empty.

## Maintenance review

Review round 2 for the shared profile list. A new coordinator file, `shared-profiles/library.pending.json`, exists only while a list save is in flight or awaiting its list write; older coordinators never read it. This closes `KNOWN-LIMITATION(profile-save-half-applied)`. No wire changes. Tests: failure-first cases in `profiles/library.test.ts`, `profile-library-migration.test.ts`, `library-edits.test.ts` and the route-level Settings browser test. README overview and onboarding are unchanged.
