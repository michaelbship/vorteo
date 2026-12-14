### Fixes

- A slow live dev server can become ready automatically for up to thirty minutes after the initial startup timeout. The coordinator stops accepting readiness replies at the cutoff, and its background checks allow shutdown.

- The browser status marker says Live dev is unavailable when a dev server that has yet to become ready leaves the browser on the static interface.

## Maintenance review

Updated the Live dev mode guide and inventory with the bounded readiness recheck. The change runs in the coordinator and requires a coordinator update. The README overview and onboarding are unaffected.
