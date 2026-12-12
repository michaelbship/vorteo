### Fixes

- The daemon kept the remaining entries of each paged agent-list read, at most 4,096 in all for the windows of one origin, so several windows reading at once, or two on a directory of a few thousand agents, still evicted each other's reads: every later page projected the whole directory again and repeated every earlier agent, up to about 59 times the directory for one read. A kept read now holds only the order of its remaining agents, and each later page projects just its own agents as they are now, skipping any removed or archived since, so each window receives the directory once however many read at once.

## Maintenance review

Scope: the daemon's kept paged agent reads and how their later pages are projected; wire formats and cursors are unchanged. The feature inventory, README overview and onboarding are unchanged.
