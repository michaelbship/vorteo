### Fixed

- Remove the unused `_accounts` parameter left in `useProviderLogin` after cutting Antigravity Host-to-Dev sign-in sync and restore the 3-argument connect call in `login-panel.tsx`.
- Stub `onAgentMoved` on the shared `asAgentManager` helper and the session/wire-compatibility test fakes that missed it after workspace move subscriptions were added to `Session`.

## Maintenance review

- Scope is limited to the leftover dead parameter in `packages/app/src/provider-usage/use-provider-login.ts` and `login-panel.tsx`, plus test fakes in `packages/server/src/server/test-utils/session-stubs.ts`, `session.workspace-git-watch.test.ts`, and `wire-compat.test.ts`.
- No wire, protocol, persistence, or runtime behavior changes beyond removing an unused hook parameter.
- Verified with focused Vitest suites (`claude-setup-login.browser.test.tsx`, `login-panel.browser.test.tsx`, `use-provider-login.test.tsx`, `session.test.ts`, `session.workspace-git-watch.test.ts`, `wire-compat.test.ts`), `npm run lint`, and full workspace `npm run typecheck`.
