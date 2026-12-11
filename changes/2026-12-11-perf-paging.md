### Fixes

- A paged agent directory read made the daemon project and sort every agent again for each page, 24 times for a directory of about 355 agents, and a client could not get a cursor to resume from later. The first page now projects the directory once and later pages are served from it, and a client may ask a daemon that advertises `agentDirectoryPagedSync` to page a sequenced read, which returns a resumable cursor on its first page; resuming from it sends only the agents that changed.

## Maintenance review

Protocol, daemon and client library only: an optional `pagedSync` request field and `agentDirectoryPagedSync` feature, a short-lived per-session store of paged reads, and a client gate; the app does not send the new form yet. The feature inventory, README overview and onboarding are unchanged.
