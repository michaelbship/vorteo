### Fixes

- The web app no longer reports the browser's harmless "ResizeObserver loop" notice as an error. Real errors are still captured.
- Pressing the realtime voice button while voice is turned off in Settings shows the reason as a toast instead of logging an error.
- The overlay scrollbar skips updates that would not change anything.
- The root error boundary logs the error and component stack as readable text.

## Maintenance review

Scope: `console-errors.ts` (benign ResizeObserver notices are recognised only when the event carries no error object), `install-early.ts` (the filter is installed before the development runtime), `realtime-voice-start.ts` (shared by the composer and the message input), `dom-overlay-scrollbar.tsx` and `root-error-boundary.tsx`. Focused tests cover the notice filter, the disabled voice start and the boundary's log line. The inventory is unchanged: these are fixes.
