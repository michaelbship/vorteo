### Features

- Auto-dismiss model release notices after applying an upgrade in Review model upgrades (including context-window sibling variants such as 1M models), while keeping unrelated new models visible until reviewed.
- Add an official provider release notes / models documentation link inside Review model upgrades (with automatic support for per-model `releaseNotesUrl` / `docsUrl` metadata).

### Fixes

- Replace the bare completion text (`Saved 1 profiles`) with a clear success checkmark state showing the target model, properly pluralized profile and workspace summaries, and notice clearance status.
- Pre-select only older same-family profiles for upgrade and show `Already on this model` inline for profiles already running the target release.

## Maintenance review

Interface polish in `packages/app/src/agent-profiles/` updated onto `main` (`8df23203c`); no protocol, server, docs, or README changes required.
