### Fixes

- The Factory runner card's test stubs the shared status mark the card now draws, instead of the single icon it drew before. Test only.

## Maintenance review

No inventory change. The status marks change made the Factory "Needs you" row draw the shared mark, and this newer test stubbed one icon by name, so it failed to load when both were present. README overview and onboarding are unchanged.
