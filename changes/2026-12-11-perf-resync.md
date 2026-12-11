### Fixes

- After a reconnect, the app downloaded every agent in the directory again, about 24 pages and 7 MB for 355 agents. When the host advertises paged sequenced reads, the app now keeps the cursor from its last complete agent read and, on a reconnect, fetches only the agents that changed or were removed, usually one page. A page reload still reads the whole directory, because cached agents lack pending permissions, modes and usage.

## Maintenance review

App directory sync only: the first agent page asks for a paged sequenced read, the cursor is kept in memory and moves only on completed reads, and hosts without `agentDirectoryPagedSync` get the same requests as before. The feature inventory, README overview and onboarding are unchanged.
