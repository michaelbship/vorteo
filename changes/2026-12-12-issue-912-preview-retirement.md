### Fixes

- A Host operator can reclaim a stopped native preview reservation after the owner releases its exact address. The broker retains the stop time so queued starts cannot revive a retired preview.
- A fresh stop after retirement checks the registered service and confirms it stopped, even when someone started it independently. The stop leaves the reclaimed slot free.
- An unconfirmed stop still blocks stale starts after a broker reload. A queued stop can retry the service until a stop is confirmed.
- Retirement withdraws the gallery claim before reusing the port. A stale stop reports a newer reservation, and stopping an unreserved service leaves capacity available.
- A stop queued during the first port allocation stops the preview and withdraws its publication. After an operator retires a reservation, its replacement refuses stops queued before the replacement was created. Legacy stop placeholders free their slots while preserving confirmed stops and unconfirmed attempts separately.

## Maintenance review

Updated the private workspace preview inventory and broker maintenance guide with the consent boundary, inactivity checks and rollback limits. The operator workflow leaves onboarding unchanged.
