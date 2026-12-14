### Fixes

- Updated `file-explorer-context-actions.spec.ts` to match PR #988's opened-file bytes download boundary: preview toolbar tests assert zero `file_download_token_request` traffic, while the held-request pending/persistent-failure/retry test exercises the file explorer download action that still requests a daemon download token.

## Maintenance review

Updated only the browser e2e test fixture in `packages/app/e2e/browser/file-explorer-context-actions.spec.ts` after PR #988; product behavior, the customizations inventory, and README overview and onboarding are unchanged.
