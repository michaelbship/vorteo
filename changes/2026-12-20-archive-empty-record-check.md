### Maintenance

- An archive request can ask the Host to archive a record only while it holds no unarchived thread. The Host checks inside the record's lifecycle lock, so a thread that arrives just before the archive is not archived with it. Nothing sends the request yet.

## Maintenance review

`archive_workspace_request` gains optional `requireEmpty`, and `archive_workspace_response` gains optional `errorCode` (`record_not_empty`). Both are tagged `COMPAT(threadFolders)`. An older daemon ignores the field and archives; an older app ignores the code and reads `error`. With `requireEmpty`, the session refuses once before anything stops, and again inside the lock through a new `assertNoThreads` hook on `archiveByScope`. A record that passes is torn down exactly as before. The check counts stored threads with no `archivedAt` that are not internal, and a failed read, or a daemon without the lock, refuses the archive. The client's `archiveWorkspace` takes `{ requireEmpty }`. Four cases sit beside the archive handler's tests, the race between the two checks among them. Added an inventory entry. README overview and onboarding are unchanged.
