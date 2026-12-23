### Maintenance

- The Host listens for archived threads at start-up and passes each one to the worktree release check. The thread folders setting stays off, so nothing is released yet.

## Maintenance review

`bootstrap.ts` registers the thread-archived listener for the daemon's agent storage. It also passes one `threadFoldersEnabled` constant, returning false, to the merge watcher and the release check. The release check gets the same options as the merge watcher. The release runs without being awaited, so archiving a thread never waits on it. Checked by reading: the session's archive request, the start-up archive path and the agent `archive_agent` tool all pass the same storage object. A finished worker archived on its parent's behalf goes straight to the agent manager and is not reported, so its worktree is kept. No new test: the wiring has no behaviour while the setting is off. Revised the worktree inventory entry. README overview and onboarding are unchanged.
