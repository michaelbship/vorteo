### Features

- A profile can carry Node access: **None (Chat only)**, or a selection of execution Nodes with an optional primary Node and Home off. A new thread on the profile starts with that selection, checked and pinned the same way as the app's Node picker. A chat-only profile launches without tools and without Nodes.
- An explicit Node list in the create request still wins. A helper gets the profile's Nodes only where the thread starting it holds them, with that thread's certificate pins; a top-level start from anything but the owner's app gets none.
- A profile switch keeps the thread's Nodes. A switch onto a chat-only profile turns tools off and clears the thread's Nodes and, through the ordinary update, its helpers' Nodes.
- Parent sharing keeps a worker’s explicit or profile Node selection made at launch, including an empty list. Existing workers and workers launched without a selection keep receiving additive grants. Chat-only workers receive no Nodes.

## Maintenance review

- Protocol: optional `nodeAccess` on profiles (both union arms pass unknown keys through) and `features.agentProfileNodeAccess`, documented under Profile Node access in `docs/protocol-compatibility.md` with a removal date.
- Server: `resolveThreadExecutionNodeBinding` and `validateAndPinCreateNodes` moved unchanged from `session.ts` to `create-agent/node-request.ts`, which both create paths use; `session.ts` still exports the resolver. `applyProfileNodeSelection` reads the profile object the launch already resolved, never a second copy. A chat-only thread saves and restores no Node fields.
- Security boundary: a table of profile Node cases, one create wiring case and one switch case; the existing switch test now also checks that a target profile's Node selection is ignored. Inventory entry added. README overview and onboarding are unchanged.
- A chat-only profile starts a thread without tools only for the owner or an agent starting a helper; any other caller is refused, as an explicit request without tools is.
- Test names describe the behaviour they check.
- Tests: when routing falls back to the profile's Codex model, the thread still gets the profile's chat-only setting or its Nodes; the owner's app on a Home-only profile starts with zero Nodes (`profile-route-launch.test.ts`, `profile.test.ts`).
