### Fixes

- Archived threads are no longer silently unarchived, and no thread is created inside an archived workspace, across prompts, resumes, refreshes and agent tool calls.
- When a thread’s workspace is archived, the unarchive error asks you to restore the workspace first.
- Archiving, restoring, creating threads in, moving threads between and unarchiving workspaces use the same lifecycle lock for each workspace involved. Archiving fails closed if any of its threads cannot be archived, and a workspace archived because its folder disappeared gets the full teardown. A workspace restored while its archive is still running keeps its folder.
- Moving a thread waits for an archive of either workspace and refuses the move if the archive completes first.
- A failed import keeps a workspace that another thread joined and preserves renames made while the import was running.
- Startup repairs threads left unarchived inside archived workspaces without deleting anything, hides them from active lists, and shows threads whose parent is missing or archived as top-level threads.
- Startup prunes stale project and archived workspace entries from the saved sidebar state after writing a backup, and keeps entries for remote and shared-folder projects.
- Agent messages to an archived thread are refused, with an error that names it a thread, both on arrival and during the short coalescing window, so the sender gets a refusal.
- The sidebar keeps loading after a cache miss until the host confirms which projects exist, and retries a failed first project fetch with back-off instead of needing a reload.

## Maintenance review

Workspace lifecycle invariants, lock ordering across recovery, provisioning, import and auto-archive, and sidebar state sync were reviewed. Import rollback shares the workspace lifecycle lock with thread registration and changes only the archive state of a reopened workspace, only while the import is still alone in it. The move command takes the archive's workspace locks, in id order, before the thread lock. No wire schema is added or narrowed; the saved sidebar state keeps its format and is backed up before pruning. The workspace descriptor map reads the workspace list once and passes it to the agent directory, so hiding threads of archived workspaces adds no second read. Regression tests cover each invariant in protocol, server and app. README overview and onboarding are unchanged.

The workspace admission check runs before creating a new thread, including one started from a saved profile.

Updated the workspace notification test for a missing parent and the queued message refusal test for archived threads.
