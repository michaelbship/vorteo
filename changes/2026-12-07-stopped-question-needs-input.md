### Fixes

- A thread that has stopped with an open question now shows Needs input, on its tab and in its workspace's sidebar mark, instead of Ready to review or Idle. A thread still working keeps Working beside the question badge, because a question does not stop a turn.
- A folded project shows its workspaces' open questions added up in one badge, with a tooltip, so folding a project no longer hides a question.

## Maintenance review

The Open questions inventory entry and the design note on Open questions cards now describe how questions affect a thread's mark and a folded project. No wire change: questions already travel in agent snapshots and Needs input already exists, so older apps receive the corrected workspace mark from a newer daemon. A subagent's question still counts in the badge but not in its workspace's mark, matching the existing rule that a subagent's needs go to the thread that started it.
