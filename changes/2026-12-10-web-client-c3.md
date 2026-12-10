### Fixes

- Every agent update made the web client rewrite the pending-permission list, even when that agent's requests had not changed, so the whole interface re-evaluated twice per update. The client now leaves the list untouched unless a request was added, removed or changed, which removes one of the two re-evaluations for most updates.

## Maintenance review

Scope is one no-op guard in the app's directory-sync agent store and one test case; the feature inventory, README overview and onboarding are unchanged.
