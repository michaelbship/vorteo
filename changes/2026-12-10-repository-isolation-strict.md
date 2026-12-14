### Security

- Every `git` command the daemon and its helpers run now strips the daemon's secrets from its environment by default. When `PASEO_REPOSITORY_COMMANDS=off` is set, repository-chosen programs (hooks, filters, diff/merge drivers, `core.sshCommand`, credential helpers, editors, pagers, `uploadpack`, and submodules) are overridden via `GIT_CONFIG_COUNT` while keeping owner global and system settings in force.
- Added `PASEO_REPOSITORY_ISOLATION=strict`, which enables `PASEO_REPOSITORY_COMMANDS=off`, keeps repository `paseo.json` metadata overrides away from internal metadata agents, enforces tool-less launches for lean internal metadata calls, and refuses daemon startup if another isolation switch contradicts it.

## Maintenance review

- Scope: `packages/server/src/utils/git-process-env.ts`, every daemon `git` spawn in `packages/server/src` and `plugins/worktree-include/server/copy.ts`, `utils/repository-isolation.ts`, `utils/repository-isolation-startup.ts`, `server/bootstrap.ts`, `utils/build-metadata-prompt.ts`, `server/agent/agent-response-loop.ts`, `server/worktree-branch-name-generator.ts`, and `server/session/checkout/git-metadata-generator.ts`.
- Verification: `utils/git-process-env.test.ts`, `utils/run-git-command.posix.test.ts` (13 repository git trap programs), `server/worktree-bootstrap.posix.test.ts`, `server/worktree-branch-name-generator.test.ts`, `server/bootstrap.smoke.test.ts`, and `server/session-host/service.test.ts`.
