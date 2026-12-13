### Tests

- Synchronize the packaged `shared instructions save once while daemons reject divergent edits and retain local paths` browser test on both Host and Dev applying the saved `appendSystemPrompt` revision through `waitForSettingsConvergence` before reading back daemon configs, retaining both daemon-content assertions, divergent-edit refusal, local terminal path retention, and reload verification.
- Switch `packages/app/playwright.installation.config.ts` tracing from unconditional `retain-on-failure` to `on-first-retry` (or `retain-on-failure` when `E2E_TRACE=1`), matching `playwright.config.ts` and eliminating the 5-minute Chromium context-teardown stall while retaining failure screenshots and daemon log attachments.

## Maintenance review

Test-only synchronization and Playwright config fix; no production behavior, protocol schema, `docs/vorteo-customizations.md`, or `README.md` changes.
