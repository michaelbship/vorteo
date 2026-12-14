### Features

- Add isolated connections for plugins that implement the provider account hooks, starting with Antigravity.
- Keep Antigravity account shells and the host on the same heavy-job queue while honoring an explicit queue override.

## Maintenance review

The port retains the pinned base's Codex and Claude binding paths and its existing quota behavior. Generic binding creation checks the server capability before sending the new request.
