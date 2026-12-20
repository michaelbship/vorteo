### Fixes

- Creating a workspace whose first agent has no tools is refused on a Host that does not advertise tool access support, as creating such an agent already was. Before, the request was sent, and an older Host would have started the agent with every tool.

## Maintenance review

- Security boundary (tool access). `DaemonClient.createWorkspace` checks `agentToolAccess` before sending, with the same message as `createAgent`. Found by a line-by-line audit against the source installation, which had this check.
- One table added to the client tests next to the agent and workspace create cases: a create without tools on a Host without the feature is refused before anything is sent, for an agent and a workspace. The workspace row failed first (the request was sent) and passes now.
- Inventory: the chat-only Codex entry says the client refuses such a create on an older Host. README overview and onboarding are unchanged.
