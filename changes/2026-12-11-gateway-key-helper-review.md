### Fixes

- The gateway key helper clears `NODE_OPTIONS`, so settings a repository supplies cannot load code into the process that holds the key. It also sets `ELECTRON_RUN_AS_NODE=1`, so a daemon running under the desktop app (Electron) still runs it as Node. Without that, a desktop gateway would again say "Not logged in". (Review S1, S2.)
- A release gate can require the real Claude Code program for the gateway's real-door test, so a machine without one fails instead of passing by skipping it. (Review N2.)

### Known limitations

- `gateway-key-helper-readable` now also names a repository's settings and hooks: they run as the daemon's user, and a proxy set in a repository's settings would see the key on a plain-http gateway. Both were already true while the key sat in the environment. (Review N1.)

## Maintenance review

Gateway key helper command and comments only, with their tests; nothing stored changes.
