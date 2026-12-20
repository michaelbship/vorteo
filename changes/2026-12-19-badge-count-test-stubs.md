### Maintenance

- Test stubs of the agent manager answer the active provider subagent count that agent snapshots now carry.

## Maintenance review

Agent snapshots carry badge counts, so a session asks the agent manager for its active provider subagent count. Strict stubs of the manager throw on any method they do not provide. Two session tests failed with `countActiveProviderSubagents was called but not stubbed`.

- The shared `asAgentManager` stub answers 0, next to its existing subagent activity default.
- Every other strict manager stub that reaches a session or the WebSocket server answers 0 too: the session workspace resolution, workspace git watch and snapshot mutation ownership tests, the four WebSocket server tests and the provider account creation test.
- The two prompt delivery stubs in `agent-prompt.test.ts` never reach a session and are unchanged.

Test-only; no production code changes. The inventory needs no change. README overview and onboarding are unchanged.
