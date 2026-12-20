### Maintenance

- A thread that reaches a worktree through a symbolic link now keeps it. So does a thread whose folder cannot be resolved.

## Maintenance review

This closes the known limit for links. The release's own "thread inside" check and the one it runs under the record's lock now compare real paths as well as the record and the lexical path. A path that cannot be resolved counts as inside. `realpath` is a release dependency, so tests pass a fake. The merged pull request path still selects threads to archive by the exact lexical match, so it never archives a thread it cannot place. A thread it leaves still keeps the worktree. The release suite gains K3f (through a link) and K3g (unresolvable). Revised the worktree inventory entry. README overview and onboarding are unchanged.
