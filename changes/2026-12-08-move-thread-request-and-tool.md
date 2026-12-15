### Features

- Agents can move threads to another workspace of their project that uses the same folder, with the new `move_agent` tool. Each thread keeps its conversation, checklist, questions, journal and artifacts, and a running turn is not interrupted.

### Maintenance

- Added the `agent.move.request` message and the `agentMove` capability for the interface that follows, and made every connected client refresh both workspaces when a thread moves.

## Maintenance review

Updated "Moving a thread to another workspace" under Incomplete integrations: the request, the capability and the agent tool exist; the owner's menu item does not. Added the "Moving a thread" section to the protocol compatibility guide. New messages only, gated on a new optional capability; no existing message or snapshot field changes. README overview and onboarding are unchanged.
