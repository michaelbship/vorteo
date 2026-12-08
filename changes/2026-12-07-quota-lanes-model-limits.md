### Fixes

- A Claude account no longer reads as out in the Quotas panel or the sidebar footer chart when only one model's allowance is spent. The account keeps its own lane and number, and the spent or low model gets a thin lane beneath it on the same week, such as "Fable out · back Wed 11:00 PM". The footer cell shows it as a thin strip.

## Maintenance review

Updated the quota burn lanes entry and the per-model limits sentence under Agents, providers and accounts (both copies). One rule now decides which windows limit the whole account and which are a model's own lower limit: `splitModelLimits` in `quota-reading.ts`, used by the shared reading's `modelAwareLimits` and by the quota rows (`splitWindowRows` in `global-quota.ts`), agreed with the usage-limit display work it builds on. The Quotas panel no longer reads every window as the account's. Each limited model gets its own thin lane, least left first; the footer cell shows only the least-left one, as it has no room for more. Only a model lane's first label carries the model's name, so its words fit on one line. A unit test covers the account lane, the model lanes and their labels. README overview and onboarding are unchanged.
