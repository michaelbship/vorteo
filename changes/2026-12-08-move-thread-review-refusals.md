### Fixes

- The daemon now refuses to move a thread out of or into a protected workspace, and refuses threads that a hub execution or a controller runs, loaded or not. Protection could otherwise be bypassed by moving a thread out and archiving it, and stopping an execution archives the workspace its thread lives in.

## Maintenance review

Review fixes for "Moving a thread to another workspace" under Incomplete integrations; the entry now lists protected workspaces and execution-run threads among the refusals. No wire or stored-record change. README overview and onboarding are unchanged.
