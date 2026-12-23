### Fixes

- A Claude thread started by a model's dated name moves to another account like any other thread. Before, the automatic move was refused, and an agent's switch could pick an account whose plan lacks the model.
- An account that lists a model under a newer name, with the old one as an alias, is no longer passed over for a profile or thread that uses the old name.

## Maintenance review

The server looked up a model in an account's list in six places with different rules. All now use `findAgentModel` in `agent-sdk-types.ts`: by id, then by alias. A name without its release date is tried only for imports, as before, and for the model a Claude thread already runs, never on a gateway or an account that may pay per use. The kept-model check compares the thread's saved and reported names as one model. New threads, profile lines and gateways still need the listed name. Extended the switch and refused-launch tests with a dated name (moves; refused on a gateway and when only the other plan lacks the model) and an alias. Inventory: "Account order selection" updated. README unchanged: it does not describe model names.
