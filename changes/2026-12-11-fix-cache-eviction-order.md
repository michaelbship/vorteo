### Maintenance

- Replaced the replica cache's per-row save time and its rewrite of rows another window had evicted, both unreleased, with an eviction rank taken from the timestamp of each stored chat's own newest message, so stored chat histories keep the format older builds read and two windows cannot hold the cache over its budget.

## Maintenance review

Client-only change to the replica cache's timeline eviction, correcting the unreleased cache-eviction fragment to match; no protocol or daemon change. The feature inventory, README overview and onboarding are unchanged.
