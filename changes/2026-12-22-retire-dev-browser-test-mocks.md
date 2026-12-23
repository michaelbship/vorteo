### Fixes

- Updated partial browser test mocks in `profiles-on-installation.browser.test.tsx` and `folder-layout-settings.browser.test.tsx` to include `readRetiredExecutionEnvironmentId` and `getRetiredServerIds`.

## Maintenance review

The new retired-environment exports added in `39ff9f33e` broke two browser test files whose partial `vi.mock(...)` stubs did not export `readRetiredExecutionEnvironmentId` or `getRetiredServerIds`. Adding those two stubs restores `profiles-on-installation.browser.test.tsx` (7/7) and `folder-layout-settings.browser.test.tsx` (7/7) in Chromium with no production code changes.
