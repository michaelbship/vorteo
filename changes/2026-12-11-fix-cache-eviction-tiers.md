### Maintenance

- Kept the replica cache's protection of a chat a read is waiting for ahead of its newer protection of chats on screen, both unreleased, so opening a cached chat never loses its stored row to a chat already held in memory.

## Maintenance review

Client-only change to the replica cache's eviction order; no protocol, daemon or stored format change. The feature inventory, README overview and onboarding are unchanged.
