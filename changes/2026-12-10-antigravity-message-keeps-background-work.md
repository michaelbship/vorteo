### Fixes

- A message sent to Antigravity while it waits on a background command or timer no longer kills that work. The message joins the turn as a new prompt, `agy` ends the waiting prompt itself, and the command or timer keeps running and reports its result. Stop still ends the work.

## Maintenance review

- Scope: the ACP adapter (`packages/plugin/src/server/acp.ts` options `sleepsOn` and `steerWithoutCancel`, `acp-internal/connection.ts`), the Antigravity provider and its tests, and the customizations entry "Messages keep Antigravity background work". Other ACP providers set neither option and keep main's cancel-then-send.
- Evidence: a real `agy` 1.5.18 trace on 10 December 2026 showed that `agy` keeps `session/prompt` open while background work runs, that `session/cancel` kills that work, and that a new `session/prompt` ends the waiting prompt and keeps the work. Two existing test agents were corrected to end a waiting prompt when a new one arrives, as real `agy` does.
- Verification: new provider tests for a command and a timer failed on main and pass; a Stop test passes on both. `packages/plugin/src/server/acp.test.ts` (133 passed), `plugins/antigravity-provider/server/provider.test.ts` (33 passed), `packages/server/src/server/agent/plugin-provider.test.ts` (74 passed), `tsgo --noEmit` for the plugin package and the plugins, lint and format. The built change was driven against real `agy` for a background command and a one-shot timer: no `session/cancel` was sent, the work finished and the turn completed.
- Not changed: the thread still shows as running while the work runs. README overview and onboarding are unchanged. Needs a Host and Dev daemon update.
