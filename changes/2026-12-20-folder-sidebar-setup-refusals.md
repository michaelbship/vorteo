### Fixes

- A refused folder set-up is kept for every refused daemon and retried only when that daemon or the sidebar's Host reconnects, so several refusals no longer alternate. A set-up that failed on this device waits the same way.

## Maintenance review

Refusals are kept per daemon against that daemon's and the Host's connections, a structural refusal counts as a refused write, and acknowledgement needs a round that ended after the commit. The inventory is updated with the tidy readiness change. README overview and onboarding are unchanged because the folder sidebar is not mounted yet.
