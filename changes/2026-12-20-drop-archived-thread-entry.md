### Features

- When the owner archives a thread from the app and the folder sidebar holds a saved position for it, the app deletes that position (`dropEntries`) once the archive succeeds, so an archived thread no longer counts as something its folder holds. Nothing is sent when the archive fails, when the sidebar host does not file threads, or when no saved order names the thread.

## Maintenance review

- One call in the `onSuccess` of the maintainer's `useArchiveAgent` (`hooks/use-archive-agent.ts`); the rest is `forgetArchivedThread` in `sidebar-folders/actions.ts`, built with the protocol's `sidebarThreadEntry`.
- Known limitation, recorded beside the function and in the "Folders that hold threads: app model" inventory entry: threads archived by an agent, by the Host's own rules, from another app, with their parent, or through the subagent archive paths keep their entry. A stale entry can make the Host refuse a tidy fold, which is the safe direction.
- One test in `sidebar-folders/actions.test.ts`, which failed first against a stub. README overview and onboarding are unchanged.
