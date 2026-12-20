### Maintenance

- An archive request that carries both empty checks is refused before anything changes. An expected archive refusal is now logged as a refusal, not as a failure.

## Maintenance review

`archiveByScope` took the `assertEmpty` path and silently ignored `assertNoThreads` when a request carried both. It now throws `ArchiveChecksConflictError` (`archive_checks_conflict`) before it stops or marks anything; `assertEmpty`'s own behaviour is unchanged. The session's "no lifecycle lock" refusal is now the typed `WorkspaceEmptyCheckUnavailableError`. That refusal and `WorkspaceNotEmptyError` log at `info` as "Workspace archive refused"; other failures still log at `error`. The archive service suite gains one row. Revised the empty-record inventory entry. README overview and onboarding are unchanged.
