### Known limitations

- A thread that stopped waiting and ran out again within 60 seconds, before the episode's reset, can still take the owner's remembered "Use" answer (it must be waiting at that moment). (`account-order-remembered-answer-reentry`)
- An account chosen under "Ask me" is not capacity-checked when the answer is applied; an extra-usage account at its limit still takes the thread and bills per use. The option says it may be billed per use. (`account-order-manual-route-no-capacity-check`)
- The start-up orphan check and the late-answer check recognise account-order questions by their exact text and option layout; the text and the matcher must change together. (`account-order-orphan-question-text-match`)

## Maintenance review

Comments and notes only, for the three notes in the review of 9078fadf9. Each trade-off is marked at the code it describes, in the standard form. No executable line changes, so the review and the upgrade-and-rollback test of 9078fadf9 stand.
