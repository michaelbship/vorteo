### Maintenance

- Merge current `main` (including `#1006`, `#995`, and `#1007` carrying `#835`, `#1000`, and `#999`) into the `#836`/`#963` composer shell command and busy-session recovery stack.

## Maintenance review

Merge only. Preserved both `OwnerCommandHandOff` and `GuardedWorkerArchiveResult` in `agent-manager.ts`, updated `closeIdleRuntimeForNativeCopy` to use `this.automaticCloses.set(agentId, "release")` for `#962`'s typed `automaticCloses` map, kept `#835`'s `splitCarriedSwitches` / `insertCarriedSwitchMarkers` with `#836`'s `retained` origin map in `streamHistoryWithSubmissions`, combined `NATIVE_SESSION_BUSY_HELLO_PREFIX` with `CLAUDE_MEMORY_POOL_HELLO_SUFFIX` in `session-host/client.ts`, and combined `previewControlFeatures()` with `ownerCommandOffer(session, socket)` in `websocket-server.ts`.
