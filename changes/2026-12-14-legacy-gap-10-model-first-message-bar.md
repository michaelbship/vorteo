### Improvements

- The message bar's profile button now leads with the model and reasoning level a running conversation uses (such as `Opus 5.5 · High`), followed without a matching profile by its permissions, account, and any matching saved profile name, or with a matching profile by the profile name. Compact/phone widths keep just the model and level.
- Models and reasoning levels that came from defaults rather than recorded choices (provider defaults, daemon-reported import fallbacks via `agentDefaultModel`, or unrecorded levels) are marked `(default)`, unlisted model IDs are shortened to readable names (`shortModelName`), and running conversations name their account instead of `Choose profile` before model details arrive.
- Harmonized cleanly with "Save these settings as a profile" so unmatched running threads continue to offer saving their effective settings while matched profiles remain recognized.

## Maintenance review

App only (`model-name.ts`, `presentation-choices.ts`, `selected-preset-presentation.ts`, `preset-controls.tsx`, `composer/agent-controls/utils.ts`, `composer/agent-controls/index.tsx`, `stores/session-store.ts`, `utils/agent-snapshots.ts`, docs, and tests). Uses the existing `agentDefaultModel` daemon capability and optional `defaultModelId` snapshot field; no wire or server changes.
