### Fixes

- A thread keeps its Nodes when it is loaded again after being released for inactivity or after a Host restart. Before, a thread whose Nodes were attached from the profile menu came back with none, or with the set it had when its session was first created.

## Maintenance review

- Scope is `packages/server/src/server/agent/agent-manager.ts`, `packages/server/src/server/persistence-hooks.ts` and one case in the profile-switch test file. No protocol or app change.
- Found while auditing the other ways a thread's configuration is rebuilt, after the profile-switch defect. The stored record held the Nodes correctly; the paths that bring a thread back did not read them. Resuming a provider session assembled its configuration from the provider's session metadata and the loader's overrides, neither of which carries the Node binding for most providers. Starting a first session from a stored record (a thread with no provider session, as after a switch that carried recorded context) used a builder with no Node fields at all.
- Now every configuration rebuilt from a stored thread carries its stored Node binding, and on resume the stored record replaces whatever the provider metadata held, so a later attach or detach is what comes back. The existing narrowing of a child thread against its parent still runs afterwards.
- Verified: one new case covering both paths (it fails without the change), and the profile-switch, Nodes, agent-manager and agent-loading suites.
