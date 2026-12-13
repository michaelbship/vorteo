### Fixes

- Dev keeps its pending update if the coordinator temporarily loses access to the installed Host revision.

## Maintenance review

Covered a missing revision after the safety snapshot and the final idle check. Catch-up reuses the completed snapshot across restarts and skips a confirmed obsolete target.
