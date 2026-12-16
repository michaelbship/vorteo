### Fixes

- A thread never uses a Node without a certificate pin. An attachment with no pin, as on threads from before pinning, is pinned to the Node's registered certificate the first time the thread uses it, and held to that certificate afterwards.

## Maintenance review

- Scope is `verifyPinnedFingerprint` and `node_status` in `packages/server/src/server/nodes/agent-tools.ts`, `pinAttachedNodeOnFirstUse` in `packages/server/src/server/agent/agent-manager.ts`, its wiring in `packages/server/src/server/agent/tools/paseo-tools.ts`, tests, and one sentence in `docs/nodes.md`. No protocol change.
- The check used to return when a thread held no pin for an attached Node, so such an attachment followed whatever certificate the registry held, with no record. Owner decision: pin on first use.
- The first Node tool call on an unpinned attachment reads the registered certificate, stores it on the thread, and only then runs. The pin is saved before the call proceeds and taken back if the save fails. Concurrent first calls share one attempt. A child thread takes its parent's pin and cannot pin a Node its parent does not hold. A Node that is not registered is refused and nothing is written. A caller that is not a managed thread cannot pin and is refused.
- `node_status` lists only Nodes that pass the same check, so it no longer shows a Node the thread could not use.
- Each first-use pin is logged with the thread, the Node and the fingerprint prefix.
- Verified: one new case covering first use, concurrency, a changed certificate, an unknown Node and the child rules, and the Nodes, profile-switch, agent-manager and agent-loading suites.
