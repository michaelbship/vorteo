### Features

- A workspace with two or more threads shows a thread count with a caret in the sidebar. Press it to fold the workspace's threads out under the row, each with its own status mark, title, open-question badge and state word, most urgent first. Press a thread to open it. Workspaces start folded, and each device remembers which ones you opened.

## Maintenance review

Added the Threads under each workspace inventory entry and a design note beside the status marks. Thread lines take each thread's state from the same helper as the workspace activity index, so they cannot disagree with it. Fold choices are kept on the device and not sent to the daemon, so there is no wire change; sharing them like expanded projects would need a new sidebar state field.
