### Features

- A drag in the folder sidebar no longer leaves stray entries, carries a thread's subagents with it, respects pinned rows, and says why a drop could not be made instead of hanging. A structural folder move waits on the sidebar queue's own acknowledgement before reading where the folder ended up.

## Maintenance review

Added two folder sidebar inventory entries (drops, and the drop acknowledgement). The README overview and onboarding are unchanged because the folder sidebar is not mounted yet.
