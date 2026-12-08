### Fixes

- Updating the active theme in place now resizes mounted interface text and controls at once on web. Unistyles announced the change before refreshing the copy of the theme it restyles from, so sizes lagged one update behind.

## Maintenance review

Dependency patch only; no app code, protocol, daemon or storage change. Extends `patches/react-native-unistyles+3.2.4.patch` so `updateTheme` refreshes its CSS-variable theme copy before notifying subscribers, in the module, CommonJS and source builds. One case in the existing Unistyles web test covers the order, and the Unistyles guide describes it. Built-in theme switches already masked the lag because the appearance updater patches every theme in turn; a selected plugin theme replaced in place did not. The inventory is unchanged. README overview and onboarding are unchanged. Source only; not published or installed.
