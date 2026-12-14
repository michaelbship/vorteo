### Fixes

- Web components use the updated numeric theme values as soon as the active theme changes in place.

## Maintenance review

The Unistyles web patch refreshes the CSS-variable theme copy before notifying subscribers. The source, module and CommonJS builds use the same order. The web batching suite covers the notification, and the theme guide and customizations inventory document the update. README overview and onboarding are unaffected.
