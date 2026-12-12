### Fixes

- Stopped the replica cache from putting a failed save's directory changes back on top of what replaced them while it ran, a full directory refresh or the server's removal and re-adding, so an archived workspace no longer returns after a reload and a saved position never covers part of a server's list.

## Maintenance review

Client-only change to how the replica cache retries a failed save; no protocol, daemon or stored format change. The feature inventory, README overview and onboarding are unchanged.
