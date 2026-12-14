### Maintenance

- Bring Clear finished up to date with `main` after provider continuity (#981) and lab readiness declarations (#982).

## Maintenance review

The only conflict was the worker inventory: `main` added the Antigravity follow-up entry next to the Workers entry this branch rewrote, and both are kept as written. The automatic merges of the server-info schema, the agent manager and its tests keep both sides; Clear finished's guarded archive and the shared finish rule are unchanged, and the focused tests and full typecheck pass on the merge.
