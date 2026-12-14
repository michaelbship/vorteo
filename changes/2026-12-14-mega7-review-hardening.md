### Fixes

- Refuse repository-configured `core.gitProxy` (first-match-wins) and reset repository-scoped `core.attributesFile` under `PASEO_REPOSITORY_COMMANDS=off` and `PASEO_REPOSITORY_ISOLATION=strict`, and pass `lean: strictRepositoryIsolation()` on workspace title suggestions.
- Refuse `redirectOrigins` Host headers on plain-systemd room listeners instead of redirecting to `public.origin`.
- Use plain + GFM-table CommonMark AST code-range intersection, bounded fixed-point sanitization, and backslash-aware image-bang neutralization in `questionMarkdown()` so fence desynchronization, escaped backticks, post-mutation parse shifts, GFM table splits, and non-inline image forms cannot bypass raw-HTML/image sanitization; clamp forwarded option notes to `NOTE_MAX_LENGTH`.
- Add `sync()` on `OpenTabLabelWriter` (and call it unconditionally in `useOpenAgentTabLabels`) to drop holds and cancel wake timers on confirmation or tab close; guard `startPolling()` against self-stopping callbacks and prune detached queries in `pollingInterval()`; guard `CardDisclosure` tag measurement on `sizes.actual > 0` and active `titleTag`.

## Maintenance review

Hardened security boundaries, Markdown sanitization, and client polling/label lifecycles across `packages/server` and `packages/app` with regression unit and e2e tests; no wire protocol or README changes.
