### Maintenance

- The worktree release now judges threads against the whole worktree folder, counts live threads not yet stored, and passes the automation gate and setup stop that other teardowns pass. Two overlapping releases of one record no longer race.

## Maintenance review

Edge cases of the worktree release:

- "Inside" is judged against the folder `archiveByScope` removes: the record's `worktreeRoot`, else the owned worktree path, else its `cwd`. It counts live non-internal threads as well as stored ones.
- The release requires and forwards `assertWorkspaceAutomationAllowed` and `stopWorkspaceSetup`, wired in `bootstrap.ts`.
- Only one release per record runs at a time; a second is kept as `already-running`. An archive that archived no record reports `not-found`.
- A worktree at the filesystem root contains every folder. The retained-Factory check also compares worktree roots. The switch is re-checked after the git read.
- The release suite gains K3h, K3i, K5b (a Factory record with another cwd in the same worktree root keeps the worktree) and X3 to X8. Row X5 starts both releases before the git read finishes, so a version without the guard fails on the assertion instead of hanging.

Revised the worktree inventory entry. README overview and onboarding are unchanged.
