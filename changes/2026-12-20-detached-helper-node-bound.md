### Fixes

- A thread another thread starts detached, or as a confirmed lead, on a profile that selects Nodes no longer keeps a Node its caller lost while the new thread's provider was starting. Registration narrows it against the caller's current Nodes and chain, and clears its Nodes when the caller is gone.

## Maintenance review

- Security boundary (Node access). Create passes the launch caller to registration as `launchCallerAgentId`. When it is not the thread's Node parent, `registerSession` narrows against it beside the two parent passes: once awaited, and once with no await before the thread is listed. A thread whose caller is its parent is unchanged.
- One case added to the existing worker table in `switch.test.ts`: a detached helper on a Node profile whose caller loses the Node while the helper's provider is held. It failed first on the previous tip (the helper could reach the Node through the Node status tool) and now registers with no Nodes and is refused. The table's Node status check moved into a shared helper. Whole switch, manager, create and launch-routing test files pass.
- A stored caller or ancestor is read behind its queued writes, and not at all while it is being deleted (`readQueuedStoredRecord`, the rule from the queued-read commit), so a Node removal still being saved narrows the thread. A second row in the same table holds a closed caller's removal write while the helper registers; it failed first (the helper kept the Node from the cached record) and passes now.
- The caller is passed only when the new thread starts with Nodes, so a launch without Nodes reaches the manager with the same options as before (the existing create_agent option tests are unchanged).
- Inventory: the Node access entry says so. README overview and onboarding are unchanged.
