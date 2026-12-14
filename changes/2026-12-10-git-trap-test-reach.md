### Maintenance

- The git trap test now reaches the repository's `core.sshCommand` and `diff.external`, so all thirteen planted programs are exercised.

## Maintenance review

- Scope: `packages/server/src/utils/run-git-command.posix.test.ts` only. The test setup pins `GIT_SSH_COMMAND`, which outranks a repository's `core.sshCommand`, so the test clears it; and a file with no diff driver now changes, so `diff.external` runs.
- Verification: on the previous commit's `run-git-command.ts` all thirteen traps fire, each with the fake password; with the wrapper none fires under `off` or strict and none sees the password by default (7 of 7 pass).
- Not changed: product behaviour. README overview and onboarding are unchanged.
