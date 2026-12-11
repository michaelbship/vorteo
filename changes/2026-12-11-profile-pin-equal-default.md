### Fixes

- A model the owner pins in a profile is kept even when it equals the provider's default model. Saving a profile [Opus, Sonnet] while the Claude settings name Opus as their default no longer drops Opus, and a profile pinned to that default model stays pinned instead of turning into "inherit". A profile saved with no model still stays "inherit". Older builds see the pinned model as an ordinary model on that profile.

## Maintenance review

Profile list projection only (`execution-installation/profiles/library.ts`): the per-provider settings now keep a pinned model that equals the group's default model instead of leaving it out; no other field and no stored shape changes.
