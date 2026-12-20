### Fixes

- Pictures in the Open question gallery can be pinched, panned and double-tapped to reset on the phone and the web, and dragging a zoomed picture no longer closes the sheet.
- On desktop the question gallery fills almost the whole window and places its details beside or below the picture to suit its shape.

### Fixes

- The All open questions modal, the artifact viewer and other modals keep their usual height limit; only the full-window question picture gallery grows past it.

## Maintenance review

This repository's zoomable viewer and its gestures are kept unchanged; the gallery uses its `ZoomableImage`, which gains an optional `onDimensions` callback. `AdaptiveModalSheet` gains `desktopEdgePadding="compact"`, a height cap that follows `desktopHeight`, and `enableContentPanningGesture`. The adaptive layout applies to question media only; the artifact viewer itself is not changed. Tests: adaptive layout rules and the gallery component; the test icon stub gains the panel icons. Inventory updated; README overview unchanged.

`AdaptiveModalSheet` applied `maxHeight: desktopHeight` for every caller that passed `desktopHeight`, which lifted the desktop card's 85% limit for the All open questions modal (to 92%) and the preview zoom (to 90%, or 100% expanded). The override now applies only with `desktopEdgePadding="compact"`, which only the question gallery passes. No test: the testing guide rules out asserting styles; the change is checked by reading the two callers. README and inventory unchanged.
