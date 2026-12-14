### Fixes

- Drop stale Build queue jobs when a process ID is reused or the saved process identity cannot be verified.

## Maintenance review

Queue snapshots now record the start time of the process or foreground group leader and the Linux PID namespace. The daemon checks both before showing a process-backed row from a new snapshot. Older snapshots retain PID-based liveness during the writer rollout. The development guide records polling delays and the treatment of older snapshots. The inventory records the same behavior. README overview and onboarding are unchanged.
