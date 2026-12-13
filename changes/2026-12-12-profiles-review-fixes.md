### Features

- Settings › Profiles on an installation can add and delete profiles again. Add profile creates one for a provider through the usual profile page, also from an empty list, and the first profile becomes the default. Delete profile sits on Edit details and asks first, as before; the default profile, and a profile an earlier ID or a worker setting still uses, cannot be deleted.

### Fixes

- A failed write of the shared profile list no longer stops the coordinator from starting, and no longer turns an older app's saved change into an error. The coordinator serves the reconciled list at the saved revision, logs the failure once, and writes the list again on the next profile change or synchronization pass.
- When an older app gives a profile a model that the profile already lists, the two swap places instead of the model appearing twice. Nothing is lost, the older app's settings for that model win, and later list saves are no longer refused. A list stored with a repeated model is repaired the same way.
- A list save that would make two profiles of one provider identical to older readers, for example a rename to another profile's name and settings, is refused with the profile named, instead of the synchronization pass silently merging them a few seconds later.
- A profile that an older coordinator merges into another keeps its further models and its ID on that profile.
- Make default no longer makes the open profile report that it was changed elsewhere.
- A list save waits out a list read already on its way, so the saved list is not replaced by an older one; a per-provider save refreshes the list at once.
- Fields a later build stores on a profile or a model survive this build's reconcile, so a rollback loses nothing.
- Corrected what the editor and inventory claim: a plain daemon keeps the per-provider editor, and until model-first launches land a launch uses a profile's first model whose provider matches its ID.

### Known limitations

- profile-save-half-applied (corrected): if the coordinator stops between the two writes of a list save, the next start puts the older groups' model back in its slot and moves the saved one to that model's old place, so no model is lost or doubled, but the save's order for that profile can be partly undone.
- library-after-legacy (extended): the Lean Factory account policy and system-thread launch selection resolve profiles without the list, so an ID only the list knows gets no quota exemption there.

## Maintenance review

Review round 1 fixes for the shared profile list: coordinator profile service and reconcile, the Settings › Profiles editor and its list hook. No wire or stored shape changes: a new migration issue reason `merged-into-alias` is reported only in the coordinator log and migration record. Tests: failure-first cases in `profiles/library.test.ts`, `profile-library-migration.test.ts`, `profile-library.hook.test.tsx`, the editor and route-level browser tests, and a real owner round trip in `server.e2e.test.ts` replacing a duplicated legacy case. The "One shared profile list" inventory entry is corrected. README overview and onboarding are unchanged.
