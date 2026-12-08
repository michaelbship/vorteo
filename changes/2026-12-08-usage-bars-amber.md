### Changes

- Usage bars read amber when an allowance is nearly out (under 10% left) and red only when nothing is left: the bars in an opened account in the Quotas panel, on a provider's Settings page and in usage cards, matching the quota lanes.

## Maintenance review

Updated the quota burn lanes entry under Agents, providers and accounts (both copies). The owner asked on 8 December for amber everywhere, keeping red for out. `usageTone` in `provider-usage/tone.ts` is the one rule: amber from 70% used, red only when what is left rounds to zero, and a source's red that its percentage explains (the daemon's own rule, red above 90% used) reads amber short of empty, while a source's red its percentage does not explain, such as MiniMax's blocked status, stays red; Claude's limit observed from a message is always 100% used and stays red. The provider window bar, the opened account's meters and the usage module's `windowTone` use it. `deriveTone` is unchanged, as the lanes use its 10% line to tell nearly out from low; balance bars take only a source's tone and are unchanged. No out state changed. A unit test covers the rule. README overview and onboarding are unchanged.
