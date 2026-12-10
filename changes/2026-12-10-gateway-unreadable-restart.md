### Fixes

- Restoring an unreadable gateway definitions file while the coordinator runs no longer withdraws the gateways' keys or rewrites the restored file without them.
  - A coordinator that started without readable gateway definitions now stays paused until it restarts: no gateway key check, delivery or withdrawal, and no write to the gateway file.
  - Saving a gateway is refused meanwhile, with a message that says to restart after fixing the file.
  - The recovery is: stop the coordinator, fix the cause, rename `gateway-definitions.json.unreadable` back to `gateway-definitions.json`, start the coordinator.

### Known limitations

- `gateway-definitions-unreadable`: if the gateway definitions file cannot be read when the coordinator starts, gateways and their references are unavailable, and no gateway can be saved, until the owner restores the moved file and restarts the coordinator. Their keys stay on the Host meanwhile. A file restored while the coordinator runs takes effect only at the next start.
- `gateway-unavailable-no-settings-notice`: while gateways are paused, Settings shows no gateways and does not say why. The reason is in the coordinator log and in the refusal of a gateway save. Showing it needs a new field in the strict shared-settings protocol, with compatibility handling for older clients.

### Test notes

- `accounts/gateway-key-unreadable-definitions.posix.test.ts` now restores the file while the coordinator runs. Across three reconcile passes, an ordinary settings save and three more passes, no key is withdrawn, the Host key file is unchanged and the restored file's bytes are unchanged. After a restart the gateway and its key are back, and the edit made while paused is kept. On the previous commit the same test fails: an empty withdrawal reaches the Host.
- `settings/runtime.test.ts` checks that a journal loaded without readable gateways stays paused, and leaves a file restored meanwhile untouched across a save.

## Maintenance review

Recheck 4 should-fix for model gateway accounts: the pause after an unreadable gateway file now lasts until the coordinator restarts, and the documented recovery stops the coordinator first. README overview and onboarding are unchanged.
