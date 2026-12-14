### Features

- The Host can find every conversation its Claude Code, Codex and other provider folders hold, across all accounts, and say for each whether it is new, already in Vorteo, archived in Vorteo, still being written to, or from a folder that is gone, and which project it would join.
- A dry run of a batch import reports what would happen to each chosen conversation and each project's thread count now and after, without changing anything.
- A batch import brings the chosen conversations in one after another through the existing import, reports each as it finishes, and calls one imported only after re-reading the thread it created. Conversations already in Vorteo, active or archived, are left alone, so running the same batch twice adds nothing.

### Fixes

- Importing one conversation no longer gives it a second thread when a thread on another account already holds it, as after a conversation was carried between accounts; the single-import list hides such conversations too.
- An import that fails after reopening an archived workspace leaves that workspace archived again.

### Maintenance

- New requests `agent.import.find_conversations` and `agent.import.import_conversations`, gated on the optional `conversationImport` capability. Status, outcome and placement values are plain strings so later values parse on older clients.
- The import placement rule now has a read-only twin, `describeImportPlacement`, beside `findOrCreateWorkspaceForDirectory`, so the dry run and the import place a conversation the same way.
- Listing importable sessions accepts a per-provider limit, so one account's sessions no longer crowd out another's in the merged list.
- A batch unloads each thread after verifying it, as after a restart, so a large Codex batch does not leave one app-server per conversation running, and is capped at 2,000 conversations.

## Maintenance review

Added a Conversation import from the Host's folders entry under Projects, devices and interface in the customizations inventory. Daemon, protocol and client only; the screens follow separately. An independent review found a cross-account duplicate in the single import, unguarded per-item errors, sidebar-inconsistent counts and unbounded batches; all are fixed, and two of its cases now fail on the first commit. Covered by six cases in the existing import-sessions suite that drive the real Claude provider over invented transcripts in two account folders with file-backed registries, and check that the provider folders are byte-identical afterwards. README overview and onboarding are unchanged. Source only; not installed.
