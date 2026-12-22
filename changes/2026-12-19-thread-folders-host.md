### Features

- The Host files threads in sidebar folders. `create_agent` and `update_agent` take an optional `folderId`; a new thread started by an agent takes its starter's folder unless one is given. The folder label is reserved, so only the owner's app and the Host set it. Only the owner's app sets a folder's preferred place or a daemon's starting place. Daemons that keep sidebar state advertise `threadFolders`.

## Maintenance review

Revised the "Folders that hold threads" inventory entry: the Host half is implemented, with its access table in `thread-folder-filing.ts`; no interface offers it yet. README overview and onboarding are unchanged.
