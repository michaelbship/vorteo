### Fixes

- The web client listed provider sub-agents for every agent in a workspace, and unsubscribed and resubscribed every message queue, each time an agent was added or the workspace hover card opened: hundreds of requests at once in a large workspace. It now lists each parent once per connection (again after a reconnect), keeps a released queue subscribed for a short grace period, and does not re-read queues it already holds, so adding an agent or opening the hover card sends a handful of requests and the sidebar counts stay the same.

## Maintenance review

Client-only change to the sub-agent list guard, the shared queue subscription lifetime and one query option, with one test for each of the first two; the feature inventory, README overview and onboarding are unchanged.
