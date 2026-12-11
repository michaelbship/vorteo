### Fixes

- A thread on a model gateway now reaches the gateway. Before, every gateway turn stopped at once with "Not logged in · Please run /login": the launch put the key in Claude Code's environment, and its own pinned settings, which Claude Code applies over the environment, emptied it again. The key now reaches Claude Code only through a key helper pinned in those settings. The helper prints the key from the Host key file after the key store's own checks: a private file of the daemon's user, not a link, saved for the address Claude Code sends to.
- An inherited `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`, the account's own settings file, or a repository's project settings file still cannot replace the gateway key. Every credential variable stays blank in the pinned settings, and their key helpers rank below the pinned one. Shown with the real Claude Code program against a loopback gateway.
- The key is no longer in the gateway agent's environment, so a tool such as `env` cannot print it.

### Known limitations

- `gateway-key-helper-readable` (replaces `gateway-key-in-agent-env`): a tool the agent runs as the daemon's user can still run the key helper or read the key file.
- `gateway-key-withdrawal-delay`: Claude Code keeps a helper's key for up to five minutes, so an open session can still use a withdrawn key for that long.

## Maintenance review

Claude gateway launch only (`agent/providers/claude/gateway-auth.ts`, `agent.ts`, the provider registry, a path helper in the host key store); nothing stored changes, and other Claude launches are unchanged. A new test drives the real Claude Code program against a loopback gateway. The feature inventory, README overview and onboarding are unchanged.
