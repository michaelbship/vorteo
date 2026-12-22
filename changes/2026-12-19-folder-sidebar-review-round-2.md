### Fixes

- A removal the Host refuses because the folder holds something the sender did not know of now also keeps the folder's saved order and its place in its parent, by dropping the order edits that assumed the removal.
- Only the owner's app writes a whole folder record at an id the folder set-up derives from a workspace or a project, so a folder planted there cannot make the set-up pass it by.
- The `folderId` argument of `create_agent` and `update_agent` says it applies on this daemon.

### Maintenance

- Test that `daemon.threadFolders: false` stops the Host advertising `threadFolders`; the test's session fake answers every method the server-info payload reads.

## Maintenance review

Corrected the protocol compatibility section: the first folders paragraph now points at the settled rule for places and forwards, the refused-removal rule names the order edits it drops, and the derived-id rule is stated. The "Folders that hold threads" inventory entry is unchanged in scope. README overview and onboarding are unchanged.
