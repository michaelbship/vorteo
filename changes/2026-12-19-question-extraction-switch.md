### Features

- The daemon config can switch off finding questions asked in plain text (`questionExtraction.enabled: false`). It is on by default and takes effect at the next turn end.

## Maintenance review

Optional `questionExtraction` on the mutable daemon config, under `COMPAT(questionExtraction)`; absent means on. `ProseQuestionExtractor` takes `isEnabled`, read before the free text check, so a switched-off daemon makes no model call. A separate commit so the default, or the switch itself, can be taken or left. Test: the extractor suite's switch case, written to fail first. Inventory updated; README unchanged.
