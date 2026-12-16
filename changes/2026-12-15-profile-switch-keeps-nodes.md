### Fixes

- A thread keeps its Nodes when it switches account or model. Before, any switch (from the profile menu, by an agent, or automatically after a usage limit) silently removed every Node from the thread, so its agent reported no Nodes attached while Settings showed the Node online.

## Maintenance review

- Scope is `packages/server/src/server/agent/profile-switch/command.ts` and one case in its test. No protocol or app change.
- Cause: the switch builds the thread's new configuration from a short list of source fields (folder, title, MCP servers, instructions, restrictions). The Node binding added with live Node attachment (attached Nodes, their certificate pins, the primary Node and the prefer-remote choice) was never added to that list. The app-side successor fix in the same release covered only switches that create a new thread.
- The switch now copies those four fields exactly as they were, for a loaded thread and for an unloaded one read from its stored record. It adds nothing, so a switch cannot widen what a thread can reach. The worker-recovery path already kept the whole source configuration.
- Verified: the profile-switch suite, with a case that failed before the fix. Not covered by a test: the unloaded-thread path, which the suite's fixture refuses for an unrelated reason.
