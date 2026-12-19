### Fixes

- A thread switched to a provider that has no native session handle yet keeps its full history, timestamps, turn boundaries and timeline epoch when it is opened, searched, scrolled or woken.
- Prompt index, timeline search, checklist and goal reads and the slash-command list read such a thread passively, without starting its provider.
- Scrolling back through a switched thread survives a live wake, and the client adopts a new server epoch instead of stalling on an old one.

## Maintenance review

The agent manager gains `restoreAgentFromRecord`, which shares the create path with a restoring mode, and saved timeline reads take the passive route. Its browser scroll test stubs the router, with the reason beside it. The existing switch history size rule is unchanged and remains the base. Wire schemas are unchanged. Server, store and app tests cover multi-switch backward paging, search, outline jumps and wake continuity; the browser scroll test runs with the browser suites. README overview and onboarding are unchanged.

The held-goal fixture supplies the queued read used when the goal needs a live session.
