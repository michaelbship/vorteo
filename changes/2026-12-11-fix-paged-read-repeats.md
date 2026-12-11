### Fixes

- A paged agent read whose kept pages had expired repeated recently updated agents on the next page even when sorted by creation time, so `paseo ls` could list a busy agent twice; with an updated-time sort, a daemon clock stepping back could instead leave such an agent out until the next load. Repeats now come only with an updated-time sort and allow for a backward clock step, and `paseo ls` lists each agent once.

## Maintenance review

Scope: the daemon's paged agent read fallback and the CLI's agent listing; wire formats are unchanged. The feature inventory, README overview and onboarding are unchanged.
