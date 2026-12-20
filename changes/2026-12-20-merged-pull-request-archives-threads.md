### Maintenance

- With threads filed in folders, a merged pull request archives the threads that work in its worktree, never while one of them is working or waiting. The worktree itself is released only by the check that follows the last thread's archive. Off unless the Host files threads in folders.

## Maintenance review

New `auto-archive-on-merge/archive-threads-if-safe.ts`. It repeats the merge watcher's own merged, clean, pushed and Vorteo-made checks. It refuses the whole set when any thread inside is running, starting, waiting on a permission, last stored as running, or holding an open question. Otherwise it archives each thread in order and stops at the first failure. `AutoArchiveArchiveOptions` gains the optional `threadFoldersEnabled`. The watcher's loop takes the new path only when that returns true, so `autoArchiveAfterMerge` still gates both paths. A new test file and three rows in the watcher's suite cover it. Revised the worktree inventory entry. README overview and onboarding are unchanged.
