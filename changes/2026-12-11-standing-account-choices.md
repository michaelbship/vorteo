### Fixes

- Under "Last used overall", a new thread after one that ran on a pay-per-use account (a model gateway) opens on that same account with the remembered profile and runs there; the Account step shows it with "Used last. This account is paid per use." Under "Last used subscription" nothing changes, and a later thread on a subscription account forgets the gateway.
- That is the owner's standing choice: sent as the owner's pick, and dropped the moment the draft leaves that account by any path or the owner presses another.
- No automatic refill exists after a standing choice: the draft keeps that account until the owner presses another, even if the account goes away. Send on such a draft goes to that account only, as the owner's pick; the daemon refuses it, and the app shows the daemon's message as it is. No launch happens on any other account.

### Known limitations

- The behaviour is one switch, `DECISION(7e2c9a41)` in composer/agent-controls/standing-account.ts (the owner chose "run-on-gateway" on 11 December); the alternative is described there.

### Test notes

- The mounted new-thread test records a real first launch on the gateway (the workspace tab's create request, the account the daemon reports) and opens a second draft: the gateway with its profile and the owner's pick; the subscription setting; a subscription launch clearing it; a gateway that is gone; a press elsewhere clearing the line; a new draft deciding afresh from the last launch; Send on a draft whose gateway has since gone, sent to that account only; and the switch's alternative request without the flag. Unit tests cover the stored account (set, cleared, a later version untouched) and a value read and recorded by the version-1 store as it was at b83e25ed2.

## Maintenance review

App files only. The last-used value gains an optional overallAccount in the same version 1: browser-local storage only (the app's own storage key, new on the profiles branch and read by no installed build), nothing on the coordinator or the daemon. The standing account and its reason live in the draft controls; the form state keeps its one flag and the request its one boolean. The remembered-account behaviour is one switch in standing-account.ts.
