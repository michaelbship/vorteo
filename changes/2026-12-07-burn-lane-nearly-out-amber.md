### Changes

- In the Quotas panel and the sidebar footer chart, an account that is nearly out (under 10% left) now reads amber instead of red: its lane line, its "N% left" value, its "runs out" label and its footer cell name. Red is kept for an account that is out.

## Maintenance review

Updated the quota burn lanes entry under Agents, providers and accounts (both copies). The owner asked on 7 December that nearly out not be red, so it no longer looks like out. The nearly-out threshold is unchanged: under 10% left, the `danger` range of `deriveTone` in `tone.ts` that the usage tiles share. Only its colour moves to the lanes' warning amber (`statusDotWarning` for fills and marks, `statusWarning` for text); a projected run-out's dot and label are amber too. Out keeps its solid red floor bar. The expanded account view's per-window bars and other usage surfaces still use the shared red for under 10%. README overview and onboarding are unchanged.
