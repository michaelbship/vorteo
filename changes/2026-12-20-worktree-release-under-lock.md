### Maintenance

- The worktree release now makes its last "no thread inside" check under the record's lifecycle lock, immediately before teardown. A thread that arrives just before the archive keeps the worktree, and nothing is archived or deleted.

## Maintenance review

The release passed no condition to `archiveByScope`, so a thread that started between its last check and the lock was archived with the record and its folder deleted. It now passes the `assertNoThreads` hook, which runs inside the lock before any teardown, with the release's own "works inside" test. A refusal reads as `thread-inside`. A release with no lifecycle lock is kept, as `no-lock`. The release suite's fake archive now runs the hook as the real one does, and gains rows K3e and X2; row K14 expects the hook on its archive request. Revised the worktree inventory entry. README overview and onboarding are unchanged.
