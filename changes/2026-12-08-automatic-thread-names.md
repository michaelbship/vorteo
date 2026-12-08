### Features

- Name new threads automatically from the first message, and a new empty workspace from its first thread. The tab and workspace take the first of three short names; both Rename dialogs offer all three and say which account and model wrote them, with a link to the setting. Names you choose are never replaced.

### Improvements

- Show Metadata generation open at the end of Agents rather than under Advanced, with its description as text, and say there which model names threads.

## Maintenance review

Extended the workspace title suggestion service to threads instead of adding a second naming service: one prompt, one cache keyed by the first message, apply-first with compare-and-set against renames, a one-minute timeout that cancels the provider run, and an optional `writer` on suggestion responses. New optional `agent.title.suggest.request` and response, gated by `agentTitleSuggestions`. The account rule, empty-workspace naming and the setting's placement are one constant each; under the default account rule, a workspace created with its first thread is also named on that thread's own account, and the first-message title is written in the rename lane. Added the automatic thread and workspace names entry and updated the public metadata generation guide. README overview and onboarding are unchanged.
