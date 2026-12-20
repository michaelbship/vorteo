### Maintenance

- Archiving an empty directory record now says how many open terminals will close, says nothing when none will, and keeps the general warning when the count cannot be read.

## Maintenance review

At confirmation, the page lists the record's terminals with `listTerminals(undefined, undefined, { workspaceId })` and reuses the translation `workspace.tabs.confirmations.bulk.terminals`. If the list fails, the earlier fixed sentence stays. The perform-action suite gains a row for it. Revised the Directories inventory entry. README overview and onboarding are unchanged.
