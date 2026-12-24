### Fixes

- A Claude account that has used up one model's weekly allowance is no longer treated as out for every model. Work for that model goes to another account, and the account keeps taking work for its other models. `get_account_usage` lists the used-up model under `modelCaps` instead of reporting a hold on the account.

## Maintenance review

The quota gate already scoped a Claude stop to the model family it named, but `usageLimitsByProvider` in the agent manager filed every Claude hold under the whole account. That one map feeds `get_account_usage`, the worker account picker, the worker spread and the managed-worker launch refusal, so they all skipped an account that the gate itself would have admitted. `LaunchUsageLimits` gains `claudeFamilies`, and `launchLimitedUntil` applies a family's expiry only to a launch of that family; a launch whose model is unknown still checks every family. `summarizeAccountUsage` reports a family hold as a `modelCaps` entry with `source: "usage_hold"` and leaves `holdUntil` and `status` to account-wide limits.

A hold saved without a family still loads and still covers the account, with one exception shared by the gate and the map (`claudeHoldFamily`): a usage reading taken after the stop that shows exactly one used-up window, a model family's, resetting within 15 minutes of the hold. Then the shared windows had room after the stop, so the hold is treated as that family's. Nothing is rewritten on disk. Without such a reading the hold stays account-wide until its reset.

No wire change: `claudeFamilies` and the hold-derived `modelCaps` entry are server-internal and tool output only, and no client reads them. One case each was added to the gate, picker and usage summary suites. README is unchanged.
