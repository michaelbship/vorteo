### Improvements

- Removed the Standing section from the sidebar.
- Upgraded the Profiles page with profile search, richer rows (icon, primary model count, permission level), unsaved change indicators with Discard, legacy worker link removal, and drag-to-order linked nodes.
- Simplified the Accounts page into one "When an account's plan runs out" card, moved gateway spending under Advanced, and moved Primary connection to Host & Updates (shown only while pinned).

### Fixes

- An already-broken worker link on one profile no longer blocks saving edits to other profiles, while edits that newly break a referenced worker (such as dropping its model or adding a nested worker team) remain refused.

## Maintenance review

`validateProviderPreferences` in `packages/server/src/server/agent/provider-preferences/validation.ts` now accepts `alreadyBrokenWorkerLinks` computed by `brokenWorkerLinkKeys` over the previous state plus `this.library` in `packages/server/src/server/execution-installation/profiles/service.ts`, matching `validateRetainedWorkflows` so only worker links that were already invalid before the save are tolerated while newly broken links are still refused. Added regression assertions in `packages/server/src/server/execution-installation/profiles/service.test.ts` and added `MessageCircleCheck` to the `lucide-react-native` mock in `packages/app/src/message-queue/attachment-summary.test.tsx`. App changes remove the sidebar Standing section, enhance Profiles, and simplify Accounts; edited Playwright specs (`workspace-standing.spec.ts`, `upstream-settings.spec.ts`, `execution-installation.packaged.spec.ts`, `support/helpers/settings.ts`) remain unverified until a release smoke runs. No protocol or wire schema changes.
