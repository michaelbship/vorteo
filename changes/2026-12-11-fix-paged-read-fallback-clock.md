### Fixes

- When a paged agent read continued after its kept pages had expired, the daemon chose which earlier agents to repeat by comparing update times with its own clock, so a backward clock step, or a sort by title or status, could leave out an agent that had moved before the cursor until the next load. Such a page now repeats every agent at or before its cursor for any sort that can change, and none for a creation-time sort; the extra bytes come only on this rare fallback.

## Maintenance review

Scope: the daemon's paged agent read fallback; cursors from earlier daemons still continue and wire formats are unchanged. The feature inventory, README overview and onboarding are unchanged.
