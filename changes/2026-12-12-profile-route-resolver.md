### Features

- A new thread the owner starts from the app on a profile now starts where the profile's model order and the owner's account order say. The daemon tries the profile's models top first and, for each, the accounts in the owner's order, and takes the first account that has room. A single-model profile follows the account order too. An account the owner pressed for this thread wins (`accountChosenByOwner`).
- Only the owner's own new app threads are routed. Factory, MCP, schedules, lead launches, re-creates, profile switches, CLI requests and requests from agents keep the account they name, so today's launches never fail because of routing.
- The route waits, within one bounded deadline, for the model catalogs of only the accounts the profile can use, and for a fresh usage reading when none is cached; a launch whose catalogs are still loading stays unrouted.
- A launch is held with a readable sentence, naming the accounts and the earliest reset, when no account in the order can run any of the profile's models. A pressed account that is off, signed out or gone is refused by name before anything else.
- Routing never uses an account the project excludes or that the installation does not bind in this environment, never counts the primary connection as consent to bill the owner's own threads, and never hands a launch to a gateway the profile does not name because a subscription is not ready. Accounts provided by plugins launch.

### Known limitations

- profile-route-cli-unrouted: a create request from the command-line client keeps the account it names.
- profile-codex-payer: a profile may start a Codex account under the plan's quota gate, never on credits, as the owner chose.
- library-after-legacy (narrowed): launches other than the owner's new app threads still take a profile's model from the per-provider groups.

## Maintenance review

Daemon only, plus `COMPAT(accountChosenByOwner)` in `docs/protocol-compatibility.md` (one optional create-config field, stripped before the agent is stored; older daemons drop it). New resolver, facts reader and launch path under `agent/account-order/` and `agent/create-agent/`; three account-order helpers (`accountLabel`, `offersModel`, `destinationStop`) are exported for it, without behaviour change. Scheduled runs keep main's behaviour. Tests: `profile-route.test.ts`, `profile-route.saved.test.ts`, `profile-facts.test.ts`, `profile-wall.test.ts`, `profile-route-launch.test.ts`, `session.profile-route.test.ts`, and the routing assertion restored in `profiles/library.test.ts`. The inventory gains "Model-first profile routing". README overview and onboarding are unchanged.
