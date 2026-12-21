### Fixes

- Added the missing Chinese `#thread-names` section to `public-docs/metadata-generation.zh-CN.md` and added `observePreviewChanges` to the mock client in `inline-artifact.browser.test.tsx`.

## Maintenance review

Doc and test-only CI fix for Waves 3 + 4 (`PR #1129`). Aligns `public-docs/metadata-generation.zh-CN.md` headings/anchors with `public-docs/metadata-generation.md` for `packages/website/src/content-translations.test.ts` and stubs `observePreviewChanges: () => null` on the mock host client in `packages/app/src/previews/inline-artifact.browser.test.tsx`. No runtime or web bundle files changed.
