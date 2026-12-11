### Fixes

- When saving a label write failed, the client's retry of that write was accepted but neither saved nor shown in other windows, because the daemon already held the label in memory. A write is now skipped only when the saved agent already has the label too, so the retry saves it and reaches every window.

## Maintenance review

Daemon only (the live-agent label write and the comment in the `update_agent_request` handler), with no wire or schema change; a retry after a failed save also sends its sender one extra copy of the agent. The feature inventory, README overview and onboarding are unchanged.
