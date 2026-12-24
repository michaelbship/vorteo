### Fixes

- A saved Claude thread opens again when its model no longer offers the thread's thinking level, such as Off. It continues at the model's default level and shows it. Before, the thread could not be opened.

## Maintenance review

The Claude session checked the level when it was built, for saved threads too, so a level that left the model's options blocked the thread. A saved session now opens, and a start applies the fallback a model change already used (`reconcileThinkingOptionForModel`), which also updates the stored level. While Claude Code has not reported the model, the fallback applies to that start only and the stored level stays. The fallback asks for a restart only when Claude is already running. A new thread that asks for such a level is refused as before. Added one test table next to that refusal. Inventory: "Provider management and diagnostics" updated. README unchanged: it does not describe thinking levels.
