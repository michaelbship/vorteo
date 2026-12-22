### Maintenance

- With thread folders on, a merged pull request no longer archives threads in a protected or Factory-held worktree. It checks each thread again just before archiving it, with the open-question guard on.

## Maintenance review

The release's record checks (active, a worktree, not protected, not held by a Factory) are now one shared `checkWorktreeRecord`, which the merged pull request path also runs before it reads threads. Before each archive, the path re-reads the thread's record and live state and stops when the thread is working or waiting. It also passes `guardOpenQuestions: true`, which re-checks questions under the thread's lifecycle lock. The per-thread loop moved into its own function to stay within the complexity limit. The thread path's suite gains K24 and K25, and K16 now asserts the guard. Revised the worktree inventory entry. README overview and onboarding are unchanged.
