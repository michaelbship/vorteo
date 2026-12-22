### Fixes

- A folded project no longer shows the green Ready to review dot over workspaces whose finished threads only wait on someone else's review; it shows the Waiting hourglass, as the workspace rows do.
- A workspace with one thread ready to review and another waiting on a review shows Ready to review instead of hiding the ready thread behind the hourglass.
- A workspace whose newest thread is idle no longer reads Idle or Waiting while another of its threads is working, failed or needs input; the folded project shows the same.

## Maintenance review

Scope: one rule, `resolveWorkspaceStatusState` in `sidebar-agent-state.ts`, now decides the state a workspace row, its hover card and a folded project show, from the workspace's status and its threads' states (`buildWorkspaceThreadRows`). Waiting ranks just above Idle in the roll-up. The existing marks, words and order are unchanged; project and row types now accept Waiting. A thread that needs input, failed or is working shows through an idle workspace status, so the stronger thread state is never discarded. Three cases in the project roll-up suite cover the folded project, the ready sibling and a working thread under an idle status. Updated the "One status language" inventory entry. The usage-hold state is not part of this change; it arrives with the account work and joins the same rule there.

The shared rollup carries the usage-limit hold into workspace and project marks. The synced loader still runs only for Working, with a regression case for a held row.

The project rollup tests cover an ignored archived thread and live work by a subagent in the same workspace.
