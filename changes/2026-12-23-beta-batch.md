### Improvements

- The day's interface work from the Lab installation is now part of the release, together with Michael's folders work and its Sort automatically entry in every thread menu.

## Maintenance review

Maintenance review (2026-12-23): Merged `live/main` at f11e5070f into `main` after pull requests #1156 and #1157. Three app files conflicted with #1157 and were resolved by the folders thread: `split-container.tsx` takes the Lab side, `folder-sidebar-controls.tsx` keeps both the thread family and the sort handler, and `folder-thread-menu.tsx` keeps the thread family items with the Sort automatically entry, which is withheld on a thread nested under its starter. Added the customizations inventory for the batch from the drafted entries, merged sentence by sentence with the entries `main` gained the same day; two sentences that said a Host capability was not on `main` yet were corrected for `agentFeatureKeepProfile`, `workerNodeSharingDefault` and `profileReassign`, which this batch includes, while `agentProfileApplyNodeAccess` still has no Host. Replaced two generated fragments with the named ones for threads in the sidebar. Known and unchanged: the profile deletion test that expects an explicit empty helper list fails since empty lists became free choice; the tool catalog budget and label tests fail as before. README is unchanged.
