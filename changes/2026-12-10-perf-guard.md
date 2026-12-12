### Fixes

- The daemon saved and broadcast an agent to every connected client each time a client set a label the agent already had, so older clients that repeat label writes could flood every window and slow the daemon. Such a write now changes nothing on disk and reaches no other client; only the client that sent it gets the agent back, so it still sees the label.

## Maintenance review

Daemon only (the live-agent label write and the `update_agent_request` handler), with no wire or schema change; the daemon still keeps a replaced socket of a resumed session open, because every tab of one browser shares its client id. The feature inventory, README overview and onboarding are unchanged.
