### Features

- Add the folder sidebar's owner actions as typed patch builders: new folder, rename, remove, move a folder with its contents, re-file a thread, pin, collapse and set a preferred place. Nothing calls them yet.
- Every structural edit follows the protocol's rules for structural edits: one patch of one kind, with an `editId`. A new folder is a create with its parent's saved order as a position hint; a removal sends no order; moving a folder to another parent is a `parentId` edit with the destination's order as a hint. Moves, reorders and new folders send only the destination's saved order, built from the saved list as an arrangement, so threads on a daemon that is not loaded keep their places.
- A rename is a field edit, so one that arrives late never brings a removed folder back or undoes a newer change. A removal says what the folder is believed to hold, so the Host keeps a folder another device filed into meanwhile.
- The actions decline an edit the Host would refuse instead of writing it: a folder moved inside itself, a name longer than allowed, a preferred place with a blank daemon or an unusable path, a new folder whose id is taken. A container already at the order limit takes a move and leaves the row unplaced, and dropping a row before itself leaves the order alone.
- Moving a thread writes its label on its own daemon first and reports whether it was stored: a refused move does nothing, a failed one passes its error to the caller, and the thread's place in the folder's order is saved only once the label is stored. Choosing a folder by name is stored on the thread even when the thread already shows there by rule; a drag inside one folder only reorders.

### Maintenance

- The model follows the coding standards: the tree's state type is derived from the protocol's, multi-field shapes are named, local functions are declarations, and the tests do not cast or branch.

## Maintenance review

Extended the "Folder sidebar" inventory entry. The actions test runs the actions through the Host's own patch rules: a refused move into a descendant, a removal moving contents up one level with nothing archived, the top level as an empty label, a late rename, a raced removal, saved entries for threads that are not loaded, and a refused or failed label write that saves no order entry. The cases added in review were shown failing first. For the callers: `TreePatch` gains `editId` and `dropEntries`, `FolderSidebarPorts.newId` also supplies each structural edit's id, and the pin and collapse actions take an object. The actions are the owner's only; no agent tool is added. No stored data or wire shape changes; the patches use fields the protocol already defines. README overview and onboarding are unchanged.
