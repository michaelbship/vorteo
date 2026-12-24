### Features

- A live preview behind the review proxy can report what it is really running: the checkout it runs in, the served client and backend revisions, and what each open tab applied. Unproven evidence reads as unknown.
- Project hooks integrate sibling work and update the backend. A backend update waits while the app reports occupants, and a broken build keeps showing the last page that worked.
- The record is kept per workspace and service, survives a service restart and carries its owner and pending work to the next thread.
- Each running service in Live previews lists its publication history.

## Maintenance review

The continuity layer is off unless the proxy is started with a continuity option, so existing previews are unchanged. Hooks that change the service need a token from an owner-only state file; a page inside the preview can only acknowledge a revision. Seven isolated cases cover dirty and sibling checkouts, disconnected tabs, broken builds, occupied rooms, restarts and hook failures. The Live previews card does not show the evidence yet.
