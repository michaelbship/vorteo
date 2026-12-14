### Features

- Settings can remove a model gateway: **Remove** on its row, after a confirmation, marks it removed through the revision-checked settings save, its key is withdrawn from every environment, and it can be added again at a new address.

### Fixes

- A settings save whose last step, marking the gateway entry saved, fails after `state.json` is on disk now succeeds: the reply, the live revision, the next save and a restart agree. A failed write or flush of `state.json` still fails the save.
- The owner's successful Test of a key reopens a cached rejection of that same key, so a gateway fixed on its side works again without a restart. Nothing else resends a rejected key.
- An older owner app that never saw gateways can save its provider list again while a removed gateway is in the catalog; the hidden entries come back as they were, the removed marker included.
- When the coordinator cannot load its own gateway key state, it logs why, and each Host drops the key of a gateway the installation policy removes or excludes for it.
- The coordinator's copy of gateway keys is kept out of Time Machine, as the Host's is.
- Gateway launches pin the account's own secure-storage folder in Claude Code's flag settings, so a repository's settings cannot point it at the shared default store.

### Known limitations

- `gateway-key-withdraw-only`, `gateway-test-sends-typed-key`, `gateway-account-folder-unscanned` and `gateway-coordinator-state-unreadable` are recorded in source and in the installation guide. The key helper's comment and the providers guide no longer claim protection against `LD_PRELOAD` or `DYLD_*`.

## Maintenance review

Fixes from the first ordinary and security reviews of the gateway port. Tests: an injected failure at the commit mark (`runtime.gateway.test.ts`), removal and re-adding through the owner transport (`owner-gateway-transport.test.ts`), the reopened rejection (`gateway-source.test.ts`), an older owner's rename beside a removed gateway (`server.e2e.test.ts`), Host pruning by installation policy (`host-key-store.posix.test.ts`), and an unreadable coordinator key state with a real projection and the Time Machine seam (`gateway-key-unreadable-definitions.posix.test.ts`). The providers guide, the installation guide and the customizations inventory describe the changes; the README is unchanged.
