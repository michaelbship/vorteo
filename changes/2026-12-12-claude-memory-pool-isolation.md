### Fixes

- Claude memory pools keep distinct projects and case-sensitive pool names separate. Confirmed linked worktrees, including submodule worktrees, share their repository's notes. A primary checkout with unconfirmed external metadata keeps its own notes.
- A worker can take over an existing session on an older host. New pooled launches require a session host that can honor the pool.

## Maintenance review

Updated the provider guide and customizations inventory to explain project identity, draft folders, concurrent writes and mixed-version hosting. The configuration still lives in the provider definition, so there is no README onboarding change.
