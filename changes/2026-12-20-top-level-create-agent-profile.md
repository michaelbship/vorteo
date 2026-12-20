### Fixes

- A top-level `create_agent` call that names a saved profile no longer has to name a provider as well: it may leave the provider out, or repeat the profile's provider or account. A call without a profile still needs a provider/model pair, and a bare provider without a profile is still refused.

## Maintenance review

- MCP tool input only; no WebSocket wire change. This changes the maintainer's top-level `create_agent` schema in `tools/paseo-tools.ts`: `provider` becomes optional and accepts a bare provider, and a refinement requires a provider/model pair whenever `profileId` is absent (the same rule the agent-scoped schema already applies). The handler already accepted a missing provider, because agent callers can omit it.
- Found by a line-by-line audit against the source installation, which accepted these calls. Restored its two test cases in the existing `mcp-server.test.ts` provider test (`{ profileId }` and `{ profileId, provider: "claude-work" }`); they failed first and pass now, with the missing-provider and bare-provider refusals unchanged.
- Inventory: the "Helpers start from saved profiles" entry now says it. README overview and onboarding are unchanged.
