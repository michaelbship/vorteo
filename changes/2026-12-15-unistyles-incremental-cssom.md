### Improvements

- Replace O(N²) full-stylesheet `innerText` rewrites in the `react-native-unistyles` web patch (`CSSState.add`, `CSSState.recreate`, `CSSState.remove`, `CSSState.reset`) with incremental `CSSStyleSheet.insertRule()` / `deleteRule()` updates in exact `getStyles()` media-bucket cascade order (cutting 400-style Chromium mount time from 1,306 ms to ~48 ms with zero DOM text mutations), verifying stylesheet identity, rule count, and cached `CSSRule` identity at touched indices and insertion boundaries.
- Skip redundant `UnistyleDependency.Theme` subscriber restyling in web `UnistylesRuntime.updateTheme()` when updating an inactive theme that has no scoped consumers (`UnistylesShadowRegistry.hasScopedTheme`), while still refreshing CSS variables in place and notifying active, adaptive, and scoped theme consumers.
- Keep `explorer-resize-performance.spec.ts` sensitive to CSSOM `insertRule()` / `deleteRule()` churn on `#unistyles-web` during drag measurements.

## Maintenance review

- Scope covers `patches/react-native-unistyles+3.2.4.patch`, `packages/app/src/styles/unistyles-web-batching.test.ts`, `packages/app/e2e/browser/unistyles-lifecycle.spec.ts`, `packages/app/e2e/browser/explorer-resize-performance.spec.ts`, and `docs/vorteo-customizations.md`.
- Native iOS/Android styling, wire protocol, daemon, and storage are unchanged; tag mocks without `.sheet` fall back to batched `innerText` updates.
- Verified locally: unit regression tests covering exact bucket cascade order, same-tick remove/re-add ordering, mounted scoped theme updates, and count/same-count/sheet-replacement drift recovery; real-Chromium lifecycle, cascade winner, scoped-theme repaint, and 400-style A/B mount verification across `src`, `lib/module`, and `lib/commonjs`; byte-for-byte `patch-package 8.0.1` round-trip; `git diff --check`, `oxfmt`, `oxlint`, fresh declarations, and full workspace typecheck.
