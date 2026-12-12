### Fixes

- Brings in the app follow-up's third commit: under "Last used overall" the app remembers the pay-per-use account a thread last ran on, and a workspace's default account is kept. Both are sent as the owner's pick, each behind its own switch. Both are pending Michael's decisions (questions 7e2c9a41 and b5d1f3a7, marked DECISION-PENDING in the code).

### Known limitations

- None new here; see the app's change note for the switches.

### Tests

- The full combined check on this head: account order's and the gateway's tests, every profiles suite, every changed app test, each browser file on its own call, and the strict first-session demo.

## Maintenance review

Merge of app-only changes. The last-used value gains an optional browser-local field. Nothing new is stored in shared-settings state or the daemon config.
