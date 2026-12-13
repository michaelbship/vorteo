### Fixes

- A Host operator can reclaim a stopped native preview reservation after the owner releases its exact address. The broker retains the stop time so queued starts cannot revive a retired preview.
- A fresh stop after retirement checks the registered service and confirms it stopped, even when someone started it independently. The stop leaves the reclaimed slot free.
- An unconfirmed stop still blocks stale starts after a broker reload. A queued stop can retry the service until a stop is confirmed.

## Maintenance review

Updated the private workspace preview inventory and broker maintenance guide with the consent boundary, inactivity checks and rollback limits. The operator workflow leaves onboarding unchanged.
