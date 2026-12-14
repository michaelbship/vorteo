### Features

- Agents can pass `onlyIfEmpty` to `archive_workspace`. The daemon then refuses, naming what is left, while a thread or a terminal is still in the workspace, so a workspace emptied by moving its threads out is archived only once nothing would go with it.

## Maintenance review

Added to "Moving a thread to another workspace" under Incomplete integrations: the regroup-then-archive sequence and its guard. An optional tool argument; archiving without it behaves as before. README overview and onboarding are unchanged.
