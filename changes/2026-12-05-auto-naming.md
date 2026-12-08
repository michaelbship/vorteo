### Features

- Name new threads automatically from the first message, and a new empty workspace from its first thread. The tab and workspace take the first of three short names, and Rename offers the other two without another model call. Names you choose are never replaced.

### Improvements

- Show which account and model wrote the suggested names in Rename, with a link to the Metadata generation setting, and say in that setting which model names threads.
- Name threads only through the thread's own Claude account, or the models chosen in Metadata generation, with a lean call that reads about 1,250 input tokens instead of about 25,700.

## Maintenance review

Added the automatic thread and workspace names entry under Projects, devices and interface, and described thread names, the account rule and the lean call in the public metadata generation guide. New optional `agent.title.suggest.request` and response, gated by the `agentTitleSuggestions` capability; older apps and hosts keep the plain tab rename. Removed the workspace title suggestion service, whose generation path the shared naming service replaces, with its tests. Workspace creation with a prompt, branch names, commit messages and pull request text keep their existing calls and launch. A later thread never renames its workspace, as upstream #1779 intends; Vorteo names a workspace that holds no other thread, and only with a generated name, so a short first message leaves the folder or branch name. A naming call that times out cancels its provider run. The suggestion responses carry an optional `writer`; older apps ignore it and older daemons omit it. README overview and onboarding are unchanged.
