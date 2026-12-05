### Features

- Name new threads and their empty workspaces automatically from the first message. The tab and workspace take the first of three short names, and Rename offers the other two without another model call. Names you choose are never replaced.

### Improvements

- Run title, branch, commit and pull request text generation on Claude accounts without tools, project instructions or Claude Code's system prompt, cutting one title from about 25,700 to about 1,250 input tokens.

## Maintenance review

Added the automatic thread and workspace names entry under Projects, devices and interface, and described thread names and the lean call in the public metadata generation guide. New optional `agent.title.suggest.request` and response, gated by the `agentTitleSuggestions` capability; older apps and hosts keep the plain tab rename. Upstream #1779 is kept: a thread started with a prompt in an existing workspace names only its tab. README overview and onboarding are unchanged.
