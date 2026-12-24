### Fixes

- Giving a thread a Node from the thread capabilities review, or from the Node menu on a Host that does not share by default yet, no longer stores a sharing choice the owner never made. Such a thread starts sharing its Nodes with workers when its Host is updated, instead of staying off.

## Maintenance review

Scope: `account-preset-menu.tsx` and `thread-capabilities/model.ts`, extending the previous Node menu fix. The menu now leaves the choice out for any thread without a stored one, not only on a Host that advertises `workerNodeSharingDefault`: an older Host treats a missing choice as not shared, so nothing changes there today, but a stored Off would have outlasted its update. The review's grants, **Match profile** and the automatic grant when a profile gains a Node send a choice only when they change sharing or the thread already has one; a stored On is still sent because older Hosts pass new Nodes to workers only with it. Choices already stored this way cannot be told from the owner's and stay. No protocol or Host change. The inventory entry is updated; the README overview is unaffected.
