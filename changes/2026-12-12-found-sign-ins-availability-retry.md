### Fixes

- A built-in sign-in whose first check timed out while the app was closed now has its usage read once a later check succeeds, instead of staying off until the app is opened.

## Maintenance review

Follow-up to the found sign-ins availability check. A check that times out or fails is treated as unknown and retried after 1, 5 and then every 15 minutes; only a definite answer (ready, missing or signed out) is kept. The check is registered before the provider is asked, so a provider that throws immediately leaves the sign-in out of use with no unhandled rejection. Two snapshot manager cases fail on the previous commit. `docs/providers.md` describes the retry. README unchanged. Not installed.
