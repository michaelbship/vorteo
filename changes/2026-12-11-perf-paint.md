### Fixes

- On a cold load the sidebar showed only cached agents until all of the roughly 24 agent pages had arrived, and grouped worker workspaces under their parents only after that. Each page now updates the sidebar as it arrives, workers fold from cached agents straight away, agents missing from the finished fetch are still removed only at the end, and each full refresh writes the local agent cache once instead of twice.

## Maintenance review

Scope: the app's agent directory sync (`runtime/directory-sync`), a new painted-directory flag in the session store, and the sidebar's managed-workspace folding gate; tab reconciliation, dashboard and dictation readiness still wait for the complete fetch. The feature inventory, README overview and onboarding are unchanged.
