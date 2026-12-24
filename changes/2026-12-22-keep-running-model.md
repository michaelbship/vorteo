### Fixes

- A Claude thread that moves to another Claude account keeps the model and thinking level it already runs, even when Claude Code no longer lists that model. Before, automatic moves skipped such a thread and an agent's account switch was refused.

## Maintenance review

One rule in `account-order/running-model.ts`, used by the account order, its status, the next-model check and the switch check. It applies only to the thread's own model, when both accounts' catalogs are loaded and neither lists it, and only onto a Claude web sign-in on Anthropic's address. The check of a shared profile's launch then skips the model and level it already accepted, and a saved toggle that is off and no longer offered does not block the move. New threads, newly chosen models, profile lines, other provider families, gateways and accounts that may pay per use are unchanged. Extended the switch, next-model and status tests: the automatic move, with and without a shared profile's launch, an agent's switch at Extra High, and one case per refusal. The cross-provider test now expects the switch check's new result. Inventory: "Account order selection" updated. README unchanged: the overview does not describe which models a move accepts.
