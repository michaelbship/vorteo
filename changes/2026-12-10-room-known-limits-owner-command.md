### Documentation

- The plain-systemd rooms known limit now names the owner shell command: a Host that runs no chats still runs an owner's `!` command as its own account, for the owner's direct app connection only.

## Maintenance review

Dated the `COMPAT(environmentRuntime)` and `COMPAT(chatsRefused)` tags in `packages/protocol/src/messages.ts` as permanent (absence means no evidence) and documented the owner shell command in `docs/execution-installation.md`. Comments and documentation only; no behaviour or wire change.
