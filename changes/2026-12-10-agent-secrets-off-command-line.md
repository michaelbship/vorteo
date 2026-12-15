### Security

- Claude chats no longer put the agent-tool token, MCP server headers or settings values on their command line, where every account on the machine can read them. They go to private 0600 files in a 0700 per-launch directory that is removed when the child exits.
- Commands from a repository's `paseo.json` (worktree setup and teardown, auto terminals and workspace scripts) no longer receive the daemon's password or other Vorteo secrets in their environment. An installation can turn them off entirely with `PASEO_REPOSITORY_COMMANDS=off`.

## Maintenance review

- Scope: `packages/server/src/server/agent/providers/claude/` (`launch-config-files.ts`, the spawn hook in `query.ts`), `packages/server/src/utils/repository-commands.ts`, `utils/worktree.ts` (setup and teardown), `server/worktree-bootstrap.ts` (auto terminals and scripts), and both terminal managers (`commandSource: "repository"`, never sent to the worker).
- Verification: `claude/settings-argv.test.ts` (token and settings secret off argv, 0600/0700 files removed on exit), `providers/provider-argv-secrets.test.ts`, `worktree-bootstrap.posix.test.ts`, and `terminal/worker-terminal-manager.test.ts`.
- Defaults keep existing behaviour; installations opt in with `PASEO_REPOSITORY_COMMANDS=off` or `PASEO_REPOSITORY_ISOLATION=strict`.
