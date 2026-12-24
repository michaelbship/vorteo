### Features

- A live preview behind the review proxy can report what it is really running: the checkout it runs in, the served client and backend revisions, and what each open tab applied. Unproven evidence reads as unknown.
- Project hooks integrate sibling work and update the backend. A backend update waits while the app reports occupants, and a broken build keeps showing the last page that worked.
- The record is kept per workspace and service, survives a service restart and carries its owner and pending work to the next thread.
- Each running service in Live previews lists its publication history.

## Maintenance review

The continuity layer is off unless the proxy is started with a continuity option, so existing previews are unchanged. Hooks that change the service need a token from an owner-only state file; a page inside the preview can only acknowledge a revision. A kept page is never one made for a signed-in visitor and is replayed under its original security headers. Status without the token hides full paths and hook error output, and checkout reads are shared and briefly cached. Seven isolated cases cover dirty and sibling checkouts, disconnected tabs, broken builds, two visitors, occupied rooms, concurrent updates, restarts, forged acknowledgements and hook failures and timeouts. An existing proxy test that failed about one run in twenty on a busy machine now allows for the delay. The Live previews card does not show the evidence yet.
