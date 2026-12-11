### Fixes

- While the agent directory loads, an agent restored from the local cache now shows whether it is running from the fetched page instead of keeping its cached state, which could be days old, until the load completes. Only an agent whose turn a timeline stream changed since the last completed load keeps its on-screen turn.

## Maintenance review

Scope: page painting in the app's agent directory store only; the completed load, live updates and timeline streams handle turns as before. The feature inventory, README overview and onboarding are unchanged.
