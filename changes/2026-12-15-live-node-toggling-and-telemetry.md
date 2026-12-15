### Added

- Add live active-thread execution node toggling (`attachedNodeIds`, `primaryNodeId`, `hostExcluded`) to `update_agent_request`, gated behind `features.executionNodesLiveAttach` and restricted to owner app sessions, so toggling nodes or switching Primary in Choose profile takes effect immediately without starting a new thread.
- Default new root workspaces and threads to all registered nodes (online or offline) unless manually disabled, and preserve node attachments across profile and environment handoffs.
- Return live Host RAM, disk, and processor load (`hostTelemetry`) on `nodes.list.response` and `nodes.refresh.response`, and show RAM, disk, and load identically on both Host and connected node cards.
- Unify Stage 1 node cards identically across New workspace and Choose profile with a text-only exclusive `Primary` button, right-edge stylized check badge, visually disabled state for offline selected nodes, and legacy Dev container hidden whenever Host is present.

### Fixed

- Deliver `previews.changed` and other session broadcasts to external and routed sessions in `VoiceAssistantWebSocketServer.broadcast()` via `listSessions()`.

## Maintenance review

- Kept all new wire fields optional with `COMPAT` tags and gated live active-thread node updates behind `features.executionNodesLiveAttach`, preserving compatibility with older daemons and clients.
- Restricted live active-thread node updates on `update_agent_request` to authenticated owner app sessions so untrusted agents cannot self-escalate execution node bindings; subagents retain fail-closed parent inheritance.
- Added a 5-second cache and 500ms timeout around macOS `vm_stat` / `statfs` Host telemetry collection so repeated picker opens never stall the daemon.
