### Fixes

- A declined Codex session carry closes the rollout files it opened.
- A session is no longer carried between two accounts whose service differs only inside the account's own files: Claude Code's `settings.json` `env` and Codex's `config.toml` provider now count when deciding whether two accounts reach the same service.
- A thread whose latest switch carried its native session keeps its earlier history visible after a rollback to an older daemon.

## Maintenance review

`codex/session-carry.ts` closes its line readers in `finally`; a case compares the process's open files before and after each declined path. `claudeBackend` and `nativeSessionBackend` also read the few keys that name a service from the account's own home (never credentials); a file that cannot be read with certainty declines the carry, and a missing file declares nothing. After a carried switch the daemon writes a small history segment under that switch's id, holding the carried markers and linking to the retained chain, because an older daemon replays only the chain ending at the latest switch's segment; this daemon's reload is unchanged, and a reader written from the older logic is tested against it. On an older daemon the carried marker shows before the session's messages. `docs/agent-presets.md` and the inventory updated. README overview and onboarding are unchanged.
