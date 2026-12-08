### Changes

- In the Quotas panel, a Claude model with its own limit below the account's, such as Fable, now shows as a chip under the account's lane with its own number ("Fable 6% · out ~Tue 7 PM", "Fable out · back Sat 4:00 AM"), and each stretch when it cannot be used is bracketed over the account's lane ("no Fable until Sat 4:00 AM"). This replaces the thin second lane. The account's lane and number stay the reading.

## Maintenance review

Updated the quota burn lanes entry under Agents, providers and accounts (both copies). The owner picked this design on 7 December over the thin second lane. `modelLimits` in `runway.ts` replaces `modelLanes`: chips come from the shared `splitModelLimits` rule, so only a model with its own reported limit below the account's is named; a stretch is the model's out stretch joined with any account-out stretch it touches, starts at the run-out mark when the pace reaches it, reads back not known when no reset was given, and merges with an overlapping stretch of another model. The footer cell keeps the model's thin strip, as a bracket cannot be read at that size. A unit test covers each case. README overview and onboarding are unchanged.
