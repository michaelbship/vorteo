### Fixes

- After a model gateway is saved, rolling the coordinator back to a release without gateway accounts no longer stops it from starting. Gateway definitions, saved or removed, now live in their own file beside the shared settings, which older coordinators never read. They come back in place after the next update, and settings that the older release saved in the meantime are kept.

### Known limitations

- `gateway-definitions-revision-match`: see the gateway references change note; the description there replaces this one.

### Test notes

- `settings/runtime.test.ts` checks the file split against the account setup shape that the live/main coordinator (c77182376) accepts. The real cross-version check, the unchanged live/main settings service starting on state written by this code with a gateway saved and with one removed, ran outside the repository from a worktree of that commit; see the gateway-rapid progress notes.

## Maintenance review

Rollback safety for model gateway accounts. The settings journal (`createSettingsJournal`) splits gateway definitions out of `state.json` into `gateway-definitions.json` on every write and merges them back on read, so the settings service and its clients are unchanged. A `state.json` that already holds gateways inline still reads, and moves them out on its next write. No file is written while no gateway was ever saved. Capability gating and the behaviour for older clients and daemons are unchanged. README overview and onboarding are unchanged.
