### Fixes

- A gateway thread no longer stops with "Not logged in": Claude Code applied the blank credential pinned in its flag settings over the key passed in its environment. The key now reaches Claude Code only through a pinned `apiKeyHelper` that prints it from the account's host key file after the key store's own checks, and it is in no environment variable and nowhere on the command line.
- The key helper clears `NODE_OPTIONS`, so settings a repository supplies cannot load code into the process that holds the key, and sets `ELECTRON_RUN_AS_NODE=1`, so a daemon running under the desktop app still runs it as Node.
- The agent front-door table classifies the gateway test route as a credentials route.

### Known limitations

- `gateway-key-helper-readable`: a tool the agent runs, or a repository's settings or hooks, run as the daemon's user and can still run the helper or read the key file; a proxy set in a repository's settings would see the key on a plain-http gateway. This was as true while the key sat in the environment.
- `gateway-key-withdrawal-delay`: Claude Code keeps a helper's key for up to five minutes, so an open session can use a withdrawn key for that long.

## Maintenance review

Ports the installed key-helper fix and its review hardening onto main. The daemon home is now passed to the provider registry so a gateway account can name its key file. The launch capture test asserts that the key is in no environment variable and nowhere on the command line, that the helper prints exactly the key, refuses another address, a readable file and a link, and still prints the key under a hostile `NODE_OPTIONS`. Main still passes Claude's flag settings inline, so the installed assertions about private launch files are not part of this change. The real Claude Code test runs the program on PATH or the agent SDK's bundled one against a loopback gateway. The providers guide, the installation guide's known limitations and the customizations inventory describe the helper; the README is unchanged.
