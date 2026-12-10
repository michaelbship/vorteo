### Fixes

- An unreadable gateway definitions file no longer costs the gateways their keys. The coordinator used to treat every gateway as removed, withdrawing each key from the Host and discarding it. While the file cannot be read, gateway key checks and withdrawals now pause, so after the file is restored every gateway works again with its key.
- The unreadable file is moved aside once, to `gateway-definitions.json.unreadable`, instead of being copied and reported again on every settings save. Saving a new gateway is refused while the moved file waits, so the unreadable gateways are never replaced by a new file.

### Known limitations

- `gateway-definitions-unreadable`: if the gateway definitions file cannot be read, gateways and their references are unavailable, and no gateway can be saved, until the owner restores the moved file by hand. Their keys stay on the Host meanwhile.

### Test notes

- `accounts/gateway-key-unreadable-definitions.posix.test.ts` runs the real settings journal, the gateway key runtime and a stub Host with the real key store and consumer. A permission problem makes the file unreadable. Across a restart nothing is delivered or withdrawn and the Host key file is unchanged; after the owner restores the file the gateway is ready with the same key; a real removal by the owner still withdraws the key. Without the pause the test fails: an empty withdrawal reaches the Host.
- `settings/runtime.test.ts` covers the move aside, a single warning, no write while no gateway is saved, the refused gateway save, and the return of every gateway once the file is restored.

## Maintenance review

Recheck 3 should-fix and minor for model gateway accounts: the settings service now reports when saved gateways cannot be read, and the gateway key runtime pauses while it does. README overview and onboarding are unchanged.
