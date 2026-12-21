### Fixes

- Attaching execution Nodes when a thread is created now needs a direct, password-authenticated owner app session, the same rule as attaching them later. Command-line, service, plugin, passwordless, routed and host-linked sessions are refused. An empty Node list, and a thread started by another thread (held to that thread's Nodes), are unchanged.
- A helper resumed under a stored parent that has no saved settings now ends with zero Nodes, as a later Node change already treated that parent. Before, the check stopped there and the helper kept its Nodes.
- A Node removed from a parent while its helper was still starting no longer reaches the helper. The helper is checked against its parents just before it is listed.

## Maintenance review

- Security boundary in `session.ts` (create) and `agent-manager.ts` (resume and registration). Each fix has a test that failed on the code before it: one session case table and two agent manager cases, plus one case that a stored helper with no provider session keeps a parent's removal.
- No wire or stored-data change. The documented Node rules are unchanged; these paths now follow them, so no inventory entry changes. README overview and onboarding are unchanged.
- Tests: a thread resumed with its provider session on a new manager keeps its stored Nodes and primary Node (`agent-manager.test.ts`).
