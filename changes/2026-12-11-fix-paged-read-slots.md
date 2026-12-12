### Fixes

- Every window on one origin shares one daemon session, which kept at most four paged agent-list reads, so five or more windows loading at once evicted each other's reads and every later page repeated all earlier agents. The session now keeps up to 64 reads and 4096 entries in all, so several windows reading a large directory at once each receive it about once.

## Maintenance review

Scope: the limits of the daemon's kept paged reads; wire formats are unchanged. The feature inventory, README overview and onboarding are unchanged.
