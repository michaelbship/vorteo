### Fixes

- Folder sidebar: a set-up, a new folder, a removal, an Undo and a folder move each travel alone, with an identity. Sending one again, late or twice, no longer brings a folder back, deletes it, or loses what it held; an Undo sent again after a second removal no longer revives the folder.
- Folder sidebar: a device's saved order can only rearrange a folder's contents, never drop a thread or a folder from it. A thread's saved position goes only when the owner archives it.
- A later daemon's Projects take their place in the folder sidebar by the saved Project order, instead of at the end.

### Maintenance

- `applySidebarStatePatch` classifies a patch with `classifySidebarPatch`, which the app's queue calls too. A structural patch holds one kind and an `editId`; a mixed one, or one without an id, is refused whole with `SidebarStructuralPatchError` and the `rpc_error` code `sidebar_structural_patch_refused`. Each edit applies against the current tree, removals deepest first; the Host keeps every folder's entry in its parent's list and keeps the last 256 ids it applied (`appliedEdits`, Host-only). `dropEntries` deletes a thread's saved position, and an `initialize` drops every folder-tree key.
- Deleted `canMergeSidebarStatePatches` and the merge table: a structural patch is never merged. Names, pins, folds, places and arrangements still merge by key.
- Tests: the earlier merge-table and two-kind rows became mixed-patch refusals or were deleted; the remaining named rows carry an `editId`. One seeded test applies 2,000 sequences of 1 to 30 patches, with repeats and stale copies, and checks the tree's ten invariants after every step.

## Maintenance review

Rewrote the protocol compatibility section for the folder sidebar's tree: structural edits, saved order and the limits that stay. Updated the "Folders that hold threads" inventory entry. README overview and onboarding are unchanged: no screen shows the tree yet.
