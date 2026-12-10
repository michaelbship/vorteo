### Fixes

- The Profiles editor wraps on a phone: the Add a model hint no longer runs off the screen, and model rows shrink to fit. The rule that keeps one model from a profile's own provider names that provider by its label, such as Claude. Models whose provider isn't connected are greyed out without an underline.

## Maintenance review

Display-only changes to the Profiles editor; saving and the shared list are unchanged. The keep-one-model check takes an optional provider label and falls back to the provider id.
