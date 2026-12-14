### Fixes

- Move `<DevEnvironmentRow />` (status plus Ignore Dev, Resume Dev, Retry change, and confirmed Remove) into the System -> Workers legacy Dev container migration card (`environments-page.tsx`) so General -> Installation stays clean while active, ignored, or pending legacy Dev installations retain every lifecycle control.

## Maintenance review

Addresses PR #1047 review finding 1 by mounting `DevEnvironmentRow` inside the System -> Workers legacy Dev card (or as a standalone card in that pane when Dev is ignored/removing and absent from active hosts, returning null when `not-installed`). Adds Chromium browser test `legacy-dev-controls.browser.test.tsx` verifying Ignore, Resume, Retry, confirmed Remove, and empty `not-installed` rendering.
