### Maintenance

- A worktree release asked for while another runs is no longer lost: it runs once more when the running one finds a thread inside. A thread whose folder was deleted no longer keeps every worktree; only a folder that still cannot be placed does.

## Maintenance review

- The one-at-a-time guard remembers a release asked for while one runs. If the running release ends with "thread-inside", it checks once more. It never re-runs after a release that archived the record, so a record restored meanwhile stays.
- When a thread's folder is "not found", the release resolves the deepest folder that still exists and appends the rest of the path. It counts the thread as inside only when that also fails, or on any other error.
- The release suite gains X9 and K3j.

Revised the worktree inventory entry. README overview and onboarding are unchanged.
