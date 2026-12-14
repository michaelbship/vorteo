### Features

- In the project list, a workspace with two or more threads shows a thread count with a caret. Press it to fold the workspace's threads out under the row, each with its own status mark, title, open-question badge and state word, most urgent first. Press a thread to open it. A thread shows Working while one of its sub-agents in the same workspace works, as the workspace's own mark does. Workspaces start folded, and each device remembers which ones you opened.

## Maintenance review

Added the Threads under each workspace inventory entry and a design note beside the status marks. Thread lines take each thread's base state from the same helper as the workspace activity index; a line then adds its own rules (Working while a sub-agent in the same workspace works, Waiting for a pending review step), while the workspace mark summarises the whole workspace. Rows grouped by status or label have no count, and their hover card does not mention one. All workspaces' thread rows come from one walk of a host's agents; the count on a row and in its hover card subscribes to a number, and a list keeps its rows while they show the same thing. Fold choices are kept on the device and not sent to the daemon, so there is no wire change; sharing them like expanded projects would need a new sidebar state field. The overview and onboarding are unchanged.
