### Features

- Arrange mobile composer action buttons (microphone, queue, and send/stop) horizontally along the bottom-right row with consistent touch button sizing and spacing, start the upper mobile text input at a single line expanding vertically up to a few lines, and hide the Host/Dev environment icon in the profile selector unless horizontal space is wide.

## Maintenance review

Removed the stacked mobile right-side action rail and oversized empty-input vertical minimums in `MessageInput`, aligned touch action buttons and icon sizing in `Composer` and `MessageInput`, and gated `ExecutionEnvironmentIcon` in `PresetControls` behind non-compact layouts with at least 680 px of available width.
