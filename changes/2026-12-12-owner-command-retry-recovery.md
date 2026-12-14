### Fixes

- Use durable command submission keys so a retry returns the original command ID after a reconnect or server restart.
- Close a command’s timeline entry with an unknown outcome when the server restarts before recording how it ended.
- Keep command results available through runtime release and record whether the output reached the agent.

## Maintenance review

Updated the owner-command inventory for durable retries, restart recovery, process identity and delivery receipts. The README overview and setup are unchanged.
