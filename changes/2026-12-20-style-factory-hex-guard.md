### Fixes

- A test now stops a stylesheet from computing hex colours from theme values, which breaks those styles on web.

## Maintenance review

Test only (`styles/unistyles-module-scope.test.ts`); no app, protocol, daemon, SDK or storage change. On web a `StyleSheet.create` factory receives CSS variables, and the hex helpers in `utils/color.ts` (`parseHexColor`, `opaqueHexColor`, `hexColorWithAlpha`, `desaturateHexColor`) throw on them, so calling one in a factory breaks that stylesheet on web only. Native and unit tests pass hex colours and never see it, which is why the theme colour change moved such colours into `finishTheme`. The existing module-scope test now also parses every source file and fails on a call to one of these helpers inside a factory, including through an import alias, a namespace import, a destructured or reassigned name, or a local function the factory calls. One case lists the whole source tree (it passes today), and one case runs synthetic stylesheets: two forbidden calls are found with their line, and a colour computed outside the factory passes. The scan was checked against a deliberately bad stylesheet, which it reported. No inventory entry: no behaviour changes. README overview and onboarding are unchanged. Source only; not published or installed.
