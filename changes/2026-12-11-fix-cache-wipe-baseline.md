### Maintenance

- Kept a server's full directory refresh, unreleased with the replica cache's directory record, when the cache clears that server's stored directory for space while the refresh waits to be saved, so the next save stores the refresh whole instead of leaving a saved position over part of the list that the next reload trusted, with the missing workspaces never coming back.

## Maintenance review

Client-only change to the replica cache's space limit; no protocol, daemon or stored format change. The feature inventory, README overview and onboarding are unchanged.
