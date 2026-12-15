### Fixes

- Kept unreadable coordinator `paid-usage.json` sidecars latched to **Wait** across conflict resolutions, initial migrations with absent `state.json`, and in-memory service commits, and preserved `0o000` (`EACCES`) sidecars via hard link before atomic replacement.
- Started coordinator-managed daemons on **Wait** until a capable coordinator projects `paidUsage`, preventing silent paid-credit spending on older coordinators that hide Settings controls.
- Preserved `defaultModelId` through `projectAgentSnapshot` so incremental directory sync keeps imported-thread `(default)` markers.
- Waited for `useLibraryStartState()` before falling back to the first fitting profile on cold draft start, and disabled window-focus refetches while owner access is locked.

## Maintenance review

Hardens Paid usage fail-closed invariants, `projectAgentSnapshot` round-tripping, and cold-start draft profile selection; updates `docs/protocol-compatibility.md` to match coordinator-managed daemon `paidUsage` startup behavior.
