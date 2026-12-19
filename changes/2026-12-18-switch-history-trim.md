### Fixes

- Switch a long thread to another account whatever its size. Vorteo keeps every message and shortens only old tool output, where it used to refuse threads with more than 256 MB of history.

## Maintenance review

A fallback switch no longer has a size limit. Its history segment saves the rows a reload replays exactly and shortens tool calls older than that window to about 4 KB each; messages and plans are never cut. A synthetic thread with 5,771 full-size tool calls now writes a 70 MB segment where it wrote 340 MB, and a reload replays the same rows. Reloads skip older rows without parsing them. Segments already on disk are unchanged. README overview and onboarding are unchanged.

Review correction before release: the shared item limiter takes the item alone again, so mapping a list through it cannot read the array index as a budget, and the archive copy uses a separate shortener. The size floor skips properties JSON omits. Both have a regression case in the existing limiter suite.
