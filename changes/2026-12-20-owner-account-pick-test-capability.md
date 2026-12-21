### Fixes

- Declared `supportsAgentProfileNodeAccess` on the `owner-account-pick` browser test fake client so draft node-access launch checks resolve cleanly.

## Maintenance review

Adds `supportsAgentProfileNodeAccess: () => true` to the Proxy `fakeClient` in `packages/app/src/composer/draft/owner-account-pick.browser.test.tsx` so the draft node-access guard added in Wave 2 (`#1122`) does not mistake the mock Proxy's async fallback return value for an unsupported legacy Host daemon. Test-only change; no runtime or web bundle files changed.
