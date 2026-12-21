### Changed

- A thread whose profile turns delegation off (`workers: []`) can no longer start its provider's own hidden helper agents: Claude Code's Agent, Task and Workflow tools, Codex's multi-agent features and OpenCode's task permission are switched off for it.
- Every non-internal launch tells the agent to delegate through a visible Vorteo thread with a saved profile rather than a provider's built-in helper.

## Maintenance review

- Scope: `agent/program-helpers.ts` (new), the Claude, Codex and OpenCode providers and `system-prompt.ts`, with one case per provider in their existing tests. A thread started with delegation on is unchanged. No wire or stored-data change.
- Docs: `docs/agent-presets.md` gains the section; inventory entry added. README overview and onboarding are unchanged.
