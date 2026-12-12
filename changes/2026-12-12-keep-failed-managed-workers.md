### Fixes

- Clear finished keeps failed managed workers visible so you can inspect their errors and archive them individually.

## Maintenance review

The worker card uses the same eligibility rule for its count, confirmation and archive operation. A worker must be idle with no open turn. The daemon checks eligibility again before archive and serializes the decision with worker lifecycle changes. Guarded archive still reports a terminal close to the worker's finish watchers. An older daemon receives a fresh read before the legacy archive request. The agent lifecycle guide and worker inventory describe the rule. The README overview and onboarding still apply.
