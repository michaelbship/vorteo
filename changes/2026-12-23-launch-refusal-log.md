### Fixes

- When a thread cannot start another thread, the Host now records it in its log: which thread asked, for which profile or account, where the launch stopped and the exact message it was given. Before, some refusals were never written down and were only found when the owner tried the launch by hand.

## Maintenance review

New `create-agent/launch-log.ts`. `createAgentCommand` is wrapped so any refusal or throw writes one `Thread launch refused` warning with the path, caller thread, requested profile and provider, stage, refusal code and the message, cut to 1,000 characters; its existing catch is unchanged, so a managed worker refusal also keeps its older `Managed worker launch refused` line. `admitAgent` and `admitAndCreateAgent` mark the stage between their existing steps and change no behaviour. The `create_agent` and `request_lead_launch` tool handlers and the session create handler log failures that happen before the command, with stage `request`; an error is logged once. A lead launch preview keeps its stage for the tool's line, and its probed alternatives stay silent. The prompt, title and environment are never logged. One existing create test now also asserts the line. No wire change. Added the "Refused launches in the daemon log" inventory entry. README is unchanged.
