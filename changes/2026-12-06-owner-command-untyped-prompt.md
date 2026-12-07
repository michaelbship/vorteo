### Fixes

- A prompt handed to a thread by a caller outside the prompt type no longer fails the turn. The owner command check reads such a value as its JSON text: it passes as given when it holds no owner command record and reaches the agent as quoted text when it does.

## Maintenance review

No inventory change: the owner command entry already describes quoting of records the daemon did not issue. This closes a regression the owner command hand-off introduced in eight existing agent manager tests that pass an object as the prompt. README overview and onboarding are unchanged.
