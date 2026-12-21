### Fixes

- A thread moved to another workspace of the same project shows only in the workspace it moved to. Its tab leaves its parent's workspace tab bar instead of staying there as a stale copy. Only threads in an isolated worker worktree still roll up to their parent's workspace.

## Maintenance review

A test written first on the unchanged main reproduced it: after a move, the parent's workspace still listed the thread. The tab visibility selector now also follows workspace changes. No protocol, storage or setup changes. README overview and onboarding are unchanged.
