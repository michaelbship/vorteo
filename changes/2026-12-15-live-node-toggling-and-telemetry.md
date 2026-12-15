### Added

- Add live active-thread execution-node toggling (`attachedNodeIds`, `primaryNodeId`, and advisory `hostExcluded` on `update_agent_request`, gated behind `features.executionNodesLiveAttach` and server-side owner admission checks requiring `principalId === "owner"`, `credential === "password"`, direct non-routed non-host-linked socket, and owner app `clientType`; remains fence-grade on passwordless daemons until `#525` lands).
- Validate node IDs against the Execution Node registry on update, require `primaryNodeId` to belong to `attachedNodeIds`, and pin each attached node's TLS certificate SHA-256 fingerprint (`attachedNodeFingerprints`) so node ID reuse fails closed until re-attached.
- Add live Host RAM, disk, and 1m/5m CPU load telemetry (`hostTelemetry` on `nodes.list.response` and `nodes.refresh.response`, 5-second cache with in-flight deduplication) rendered on the Host tile alongside the `"Full host access"` label and matching remote Worker cards (`RAM · disk · load`).
- Unify the Stage 1 **Workers** picker across **New workspace** and **Choose profile**: identical cards, text-only exclusive right-edge **Primary** button, 22x22 check badge, visually disabled offline selected cards, legacy Dev container hidden when a Host exists (except when Dev is the active environment), and honest advisory caption when Host is unchecked (`hostExcluded` is an advisory prompt preference and does not sandbox Host tools).
- Default new threads started by the owner in the app picker to all registered Workers visibly checked (non-sticky across threads, capability-gated on `executionNodesLiveAttach`), while keeping the server fail-closed on absent `attachedNodeIds` so threads started by agents, schedules, Factory, CLI, `import_agent_request`, or older clients attach zero Workers unless explicitly passed.
- Persist `attachedNodeIds`, `primaryNodeId`, and `hostExcluded` in agent snapshots and the app replica cache, and emit `agent_update` when updating a stored non-live agent's node settings.

### Fixed

- Allow an agent to cancel its own in-flight `node_exec` job after live detach while blocking all other calls, and cascade live detach narrowing to active descendant subagents.
- Ensure profile and cross-environment successors never widen node attachments beyond their source thread (including legacy threads with undefined `attachedNodeIds`).
- Fall back to the draft store in the live picker when connected to an older daemon without `executionNodesLiveAttach`, and gate `hostExcluded` and empty `attachedNodeIds: []` on `create_agent_request` behind daemon capabilities.

## Maintenance review

- Scope covers protocol schemas (`packages/protocol`), client capability gates (`packages/client`), server admission/validation/telemetry/agent-tools (`packages/server`), app Stage 1 picker/store/successors/replica-cache (`packages/app`), and `docs/workers.md`.
- Every new wire field (`executionNodesLiveAttach`, `attachedNodeIds`, `primaryNodeId`, `hostExcluded`, `hostTelemetry`) is optional with `COMPAT` tags specifying version `26.12.1500` and removal date `2027-06-15`. Note: `hostExcluded` is added to `create_agent_request`, `update_agent_request`, and `AgentSnapshotPayload` as an advisory preference (inherited by subagents), and persisted in `replica-cache`.
- Verified locally: `npm run lint`, full workspace `typecheck`, `fresh-declarations`, `format`, and targeted server + app Vitest suites covering server-side owner admission (B1), create-path fail-closed table (B2), capability gating (S1/S2/S6), successor non-widening (S3), cancel-after-detach & subagent detach cascade (S5), node validation & fingerprint pinning (S7), telemetry dedupe (N2), and stored-agent `agent_update` (N3).
