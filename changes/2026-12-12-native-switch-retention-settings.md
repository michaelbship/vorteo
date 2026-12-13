### Fixes

- A successful native session carry writes only its switch markers. The retained-history size limit still applies if the switch needs a new session.
- Continuing with recorded context reuses the thread's account, profile, model, thinking, permissions and features. Changes to the profile library and older client snapshots cannot replace those settings. Recovery retains the thread's standing instructions.

## Maintenance review

Updated the account-switching inventory. The regressions exercise a native carry above the fallback size limit and a recovery request with stale settings. The request schema stays compatible and the daemon uses the current thread settings.
