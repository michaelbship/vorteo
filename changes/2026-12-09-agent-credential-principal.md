### Improvements

- The installation coordinator resolves an agent credential to exactly one environment and its server id in one place (`agent-principal.ts`). Every route that accepts either credential uses it, so the environment a request acts on always comes from the credential and the coordinator's configuration. No behaviour changes for existing installations.

## Maintenance review

First slice of "a room's token maps to that room alone" for plain-systemd rooms. Revised the "Environment network gate" entry in `docs/vorteo-customizations.md`. Coordinator-only refactor with one new test; no wire, app or README change. Source only; not installed.
