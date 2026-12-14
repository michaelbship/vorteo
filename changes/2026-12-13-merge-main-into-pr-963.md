### Maintenance

- Merge current `main` (including `#1006` / `#962` and preview retirement) into the `#836`/`#963` composer shell command and busy-session recovery stack.

## Maintenance review

Merge only. Preserved both `OwnerCommandHandOff` and `GuardedWorkerArchiveResult` in `agent-manager.ts`, updated `closeIdleRuntimeForNativeCopy` to use `this.automaticCloses.set(agentId, "release")` for `#962`'s typed `automaticCloses` map, and combined `previewControlFeatures()` with `ownerCommandOffer(session, socket)` in `websocket-server.ts`.
