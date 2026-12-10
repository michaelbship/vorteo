### Documentation

- The Sealed Rooms known limit N4 now names the owner shell command: a Host that runs no chats still runs an owner's `!` command as its own account, for the owner's direct app connection only.

## Maintenance review

Closes F4 and F5 of the independent review of the trial merge of rooms onto Rapid's line. F4: the `COMPAT(environmentRuntime)` and `COMPAT(chatsRefused)` tags in `packages/protocol/src/messages.ts` now state their removal condition (permanent; absence means no evidence), as `docs/protocol-compatibility.md` asks. F5: the "Plain-systemd rooms" section of `docs/execution-installation.md` and the "Environment network gate" entry in `docs/vorteo-customizations.md` list the owner shell command, which Rapid added after the rooms review's base, with terminals and workspace scripts. Comments and documentation only; no behaviour or wire change.
