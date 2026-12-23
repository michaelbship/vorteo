### Fixes

- Opening an idle-evicted thread from a non-passive provider (such as Antigravity) now serves the daemon's complete in-memory retained timeline immediately instead of forcing a cold provider session reload.
- Resuming an ACP session via `session/load` now preserves configuration options delivered by `config_option_update` notifications during load and no longer fails with `ACP session does not expose model configuration` when the loaded session omits `model` or `thinking` configuration options.

## Maintenance review

`Session.resolveControlTimeline` in `packages/server/src/server/session.ts` now checks `this.agentManager.hasCompleteRetainedTimeline(agentId)` before setting `loadsForHistory` for non-passive providers, allowing `fetch_agent_timeline_request`, `agent.timeline.list_prompts.request`, and `agent.timeline.search.request` to serve the complete in-process retained timeline at its existing epoch without spawning a provider process. `AcpRuntime.open` and `AcpRuntime.applyInitialConfig` in `packages/plugin/src/server/acp-internal/connection.ts` preserve notification-supplied `configOptions` when `session/load` omits them and skip re-applying unexposed `model` and `thinking` overrides during resume while keeping `session/new`, explicit `session.configure`, and `mode` enforcement fail-closed. Added unit tests in `packages/server/src/server/session.workspaces.test.ts` and `packages/plugin/src/server/acp.test.ts`. Customizations inventory and README overview and onboarding are unchanged.
