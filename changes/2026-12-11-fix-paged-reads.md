### Fixes

- All windows of one browser share a daemon session, and a paged agent read kept its remaining pages under the cursor of its last page, so two reads whose pages ended on the same agent could swap their remainders: a full read could finish with another window's few changed agents and then drop the rest of the directory, or a resumed read could skip changes. Each cursor a paged read issues now carries a random ticket, so only the read that issued it continues from its kept pages, and kept reads now expire on a timer and are released when the session closes instead of waiting for the session's next paged read.

## Maintenance review

Daemon only: the cursor of a paged `fetch_agents` read gains a ticket after a `.`, which clients already pass back verbatim, and cursors without one still continue as before; the per-session store of paged reads gains an expiry timer that never keeps the daemon running. The feature inventory, README overview and onboarding are unchanged.
