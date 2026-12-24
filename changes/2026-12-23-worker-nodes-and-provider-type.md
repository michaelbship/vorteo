### Fixes

- A thread can start workers on a profile that uses Nodes. Before, every such launch from a thread holding one of those Nodes failed with "Execution node registry is unavailable on this daemon."
- A thread that names a provider such as Claude with a model, and no profile, now starts the worker on your account of that type with the most room. Before, it failed with "Provider 'claude' is disabled" when your accounts were connected as separate accounts.

## Maintenance review

`createAgentDependencies` in `paseo-tools.ts` now passes `executionNodes`, read on each call from the same lazy getter the Node tools use; `bootstrap.ts` gives its own create dependencies (confirmed lead launches, schedules, daemon executions) a registry that reads the websocket server on use. `onAccountOfSwitchedOffType` in `create.ts` handles a thread's no-profile launch naming a provider type whose bare provider has `enabled: false`: the linked-worker picker's candidates are ranked by `placeByHeadroom` and counted in the spread ledger, falling back to the picker's own choice, else a `no-account-of-type` refusal. Named accounts, profiles, enabled types, owner-started threads and lead launches are unchanged, and every later check runs against the chosen account. No wire change. README is unchanged.
