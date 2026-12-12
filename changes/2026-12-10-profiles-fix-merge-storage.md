### Fixes

- A new thread from the owner's app on a profile, while the coordinator cannot read the profile list, now has a test: a per-provider profile launches unrouted on the account the app named, as before profiles, and an id only the list knows is refused with "Selected profile not found." instead of failing with an error.

### Known limitations

- None new. The storage and launch-path limitations are listed in their own notes.

### Tests

- `session.profile-route.test.ts`: two session-level cases with no list served. The unrouted case failed with the launch path's no-list guard removed.

## Maintenance review

Merge of the storage fixes into the launch-path fixes, plus one test file. No product code changes beyond the two merged branches. Nothing new is stored in shared-settings state or the daemon config.
