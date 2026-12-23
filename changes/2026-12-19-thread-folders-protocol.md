### Features

- Define the wire shapes for filing a thread in a sidebar folder: the reserved `vorteo.folder-id` thread label, `thread:` entries in a folder's saved order, and optional sidebar records for a folder's preferred place, each daemon's starting place and the forward left by a removed folder. The `threadFolders` capability gates them.
- Define the wire shapes for the folder sidebar's own tree: unscoped folders that hold threads, their order, fold, pin, archive and set-up records, a view-mode word, and a run-once set-up for each daemon (`createIfAbsent`) that only adds what is absent. One filing rule says where a thread shows: its own folder, else its workspace's, else its project's, else the top level. Places and forwards are settled across both kinds of folder, so the two may share an id. The earlier sidebar's records are never rewritten. Nothing uses any of this yet.

## Maintenance review

Added the "Folders that hold threads" inventory entry, marked as wire shapes only, and the matching protocol compatibility section with the folder sidebar's tree. Older clients and Hosts ignore every new field. README overview and onboarding are unchanged.
