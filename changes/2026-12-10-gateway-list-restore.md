### Fixes

- After a rollback and update, a gateway stays excluded where the owner excluded it, even if the owner edited that same list on the older release. That covers an environment's provider and metadata exclusions and a project's provider list. The older release never saw the gateway, so its edit cannot have meant to remove it. A gateway used for metadata generation also goes back to its place in that list, unless the older release emptied the list.
- The coordinator now starts even if `gateway-definitions.json` cannot be read, or the mark it writes while reading fails. It keeps a copy of an unreadable file beside it, logs a warning and starts without gateways.
- The rollback notes now say what an older release does without a primary connection: system threads run on Automatic.

### Known limitations

- `gateway-definitions-revision-match`: when an older coordinator wrote the shared settings, the last committed gateway entry is matched by settings revision only. After a re-enrollment on the older release that then saved past that revision, the stored gateways and references come back into the new catalog. A save committed in the instant before a crash, followed by a rollback before the new coordinator starts again, is not put back: a gateway that save removed comes back as not removed, and shows an error because its key was already withdrawn.
- `gateway-held-list-edits`: after an older release edited a held list, a gateway entry goes back after its nearest earlier surviving neighbour, so its place in the metadata generation order is approximate. It stays out of a metadata generation list the older release emptied.
- `gateway-definitions-unreadable`: if the gateway definitions file cannot be read, gateways and their references are unavailable until the owner restores the kept copy by hand or adds the gateways again.

### Test notes

- `settings/runtime.test.ts` covers an older release editing every held list, an emptied metadata generation list, an unreadable gateway file and a failed mark. Both new tests fail on the previous commit.
- The cross-version run outside the repository grew to 125 cases. In each of the 62 new twin cases, live/main's own settings code edits every held list and picks another primary in one owner save. The new code then reads every gateway entry back, keeps every edit and keeps the older primary.
- What an older release does with no primary comes from live/main's own code and its `launch-selection.test.ts`: a coordinator that supports Automatic, as live/main does, runs system threads on Automatic.

## Maintenance review

Completes the restore rule of held gateway references: exact match only for the primary connection, entries put back into the lists the older release edited. Reading shared settings no longer refuses a coordinator start because of the gateway file. README overview and onboarding are unchanged.
