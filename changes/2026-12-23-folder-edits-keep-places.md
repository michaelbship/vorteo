### Improvements

- A thread you dragged keeps its place when you remove the folder it is in, when Tidy folds that folder or one above the thread, and when you undo a tidy. What a removed folder held takes the folder's place in the list.
- Undoing a tidy puts each folder back above the row it stood above, also after you dragged other threads in between.
- A row you drag takes no thread along whose computer is asleep.

## Maintenance review

Making, moving and removing a folder, and Tidy's removals, are now saved by one function instead of one path each: the order as drawn, then the edit, then the spots of dragged threads. The Host's own rule for spots gained one case: a spot for a list that does not name the thread is ignored, so a removal the Host refuses costs a dragged thread nothing. Undo of a tidy has no drawn list in Settings, so it changes a spot by as much as the thread's saved place changes, and counts only threads that are shown and not pinned. No new wire fields. Known limits: a pinned thread that was dragged earlier sorts again if its folder is removed while it is pinned; the same goes for one whose computer is asleep; and undoing a tidy brings the folder back empty when its thread was filed in a folder inside it that had been removed before. The drag and drop entry of the inventory and the protocol compatibility page describe the rule. README unaffected: it does not describe sorting inside folders.
