### Changed

- A profile can set one permission level for all of its models: read-only, attended or unattended. Each model keeps its own effort. A model whose saved mode is at the level or tighter keeps it; a wider one launches with the mode Vorteo vouches for at that level on its provider.
- A model whose provider decides permissions itself (Copilot, OpenCode, plugins) keeps its own mode. A model that no mode of its provider fits does not run: a routed launch passes over it, and a launch on that model alone is refused with the reason. A profile with a level this build does not know is refused rather than guessed.
- A profile without a level launches exactly as before. Nothing is changed on upgrade.

## Maintenance review

- Protocol: optional `permissionLevel` (a string) and `profile-permission-level.ts` with the mode tiers, the vouched mode per provider and level, and `resolveProfileLineMode`, the only copy of the rule. The save rule writes each line's mode, so no capability gate; documented under Profile permission level. The rule for providers Vorteo cannot check is one constant (`UNVERIFIABLE_LINE_RULE`), so the choice is one edit.
- Server: plain launches and routed launches use the resolver. Tests: the rows P1 to P8 as one protocol table, a stored-data case read by a reader that ignores the field, a server guard that the protocol tiers match the access table, launch cases and one routed case. The editor arrives with the profile editor change. Inventory entry added. README overview and onboarding are unchanged.
- A profile with a model that cannot run at its level is not saved, so a reader that ignores the level never launches that model's wider saved mode. Known limit: the list service checks only lines that name a provider type; the editor checks lines that name an account.
