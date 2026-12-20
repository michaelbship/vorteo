### Fixes

- A removal the Host refuses now changes nothing about its folder: the clears of its order, pin, fold, place and archive that came with the removal are dropped too, so sending the same patch again is refused again instead of removing the folder.
- A guarded removal is judged against the tree as the patch's own records and edits leave it, so a child or thread the same patch moves out no longer blocks it, and one it moves in does.
- A record sent as a restore applies only while the folder is gone, so an Undo sent again cannot overwrite a rename made since.
- Merging two waiting patches now gives what sending them in order gives: a later plain removal is not held back by an earlier guard, a rename before a refused removal is kept, and a restore that named no record does not lend its name to a later write.
- A set-up's order under an unusual container name no longer fails.
- A folder moved and then removed before either reached the Host hands its contents, and its forward, to the parent it was moved to.
- A child and its parent removed in one patch are judged child first, so the result is the same however often the patch is sent.
- An Undo sent again no longer puts back the order, pin, fold or place it carried when the folder already exists.
- An accepted removal that only clears the folder's order still hands the entries to the parent, and a refused folder keeps its place when the patch rewrites its refused parent's order.
- Merging: an earlier plain removal is not put behind a later guard or undone by a later stale record, and a rename is not lost to a later Undo that turns out to be stale.

### Features

- `canMergeSidebarStatePatches` says whether two waiting sidebar patches may be merged. A queue sends the others one after the other: those with a set-up, those after a guarded removal, and those with a restore.

## Maintenance review

Rewrote the late-write paragraphs of the protocol compatibility section: removals are judged last and deepest first, a refusal drops its clean-up, restores apply only to folders that are gone and a stale one drops what it carried, the merge rules and the may-merge rule are stated, and the one remaining limit of a replayed Undo is named. The "Folders that hold threads" inventory entry is unchanged in scope. README overview and onboarding are unchanged.
