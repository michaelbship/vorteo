### Maintenance

- Checked that a command run from an agent's reply gets the owner command environment without the daemon's credential variables.

## Maintenance review

The reply-origin daemon test in `agent-prompt.test.ts` now stubs a credential-named variable in the daemon's environment and asserts the command's environment does not hold it. A reply's run and a `!` line share `OwnerCommandService.run`, which builds the environment with #836's `ownerCommandEnv`; this pins that a reply's command cannot take another path. No product code changed.
