### Features

- A thread without tools (`toolAccess: "none"`) can now run on a Codex account. Codex starts with its shell, file, plugin, browser, skill, goal, helper and MCP features off, reads no project documents or prompt files, uses a read-only sandbox and declines every approval request. A resumed thread stays without tools.
- Antigravity, OpenCode, Copilot and other plugin providers refuse a thread without tools, because they cannot turn their built-in tools off.

## Maintenance review

- Scope: `providers/codex/tool-less.ts` (new), `providers/codex-app-server-agent.ts`, `plugin-provider.ts` and the chat-only provider set in `agent-manager.ts`; Factory's Claude-only checks keep their behaviour under a clearer name. The existing manager test's refusal case moves from Codex to OpenCode.
- Security boundary: one test file covers a Codex thread on create and resume (flags, turn and thread settings, declined approvals, refused mode, plan and Chrome changes, no prompt file read) and the refusal on plugin providers and in the manager. A real Codex build with these flags is not verified on this machine.
- Inventory entry added. No wire or stored-data change: `toolAccess` already exists. README overview and onboarding are unchanged.
- A chat-only thread on Codex needs Codex 0.159.2 or later; an older Codex refuses it with that reason. Service grants that may reach threads without tools now reach chat-only Codex threads too. The Codex flags that turn tools off have not been checked against a real Codex release.
- Tests: a chat-only Claude launch also turns claude.ai account connectors off (`claude/agent.test.ts`).
