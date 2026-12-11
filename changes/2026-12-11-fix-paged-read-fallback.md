### Fixes

- When a paged agent read had to project the directory again because its kept pages had expired, an agent whose last activity moved it ahead of the read's cursor, for example by streaming output, was left out of the read, and the app then removed it from the sidebar until the next full read. Such agents now come with the next page, so a read always covers every agent.

## Maintenance review

Daemon only: the fallback of a paged `fetch_agents` continuation also returns agents changed since the projection its cursor came from, which may make that page longer than requested or repeat an agent, both of which clients already accept. The feature inventory, README overview and onboarding are unchanged.
