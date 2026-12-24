### Interface

- On a phone-width screen, the tool-call list and the single tool-call sheet now end at the bottom edge of the screen. The newest call is visible when the list opens, and moving through it with the Tab key no longer ends on rows below the screen.

## Maintenance review

Scope: `components/tool-call-sheet.tsx` and `tool-calls/detail-level/overview/sheet.tsx`. Both sheets laid their content out for the full height of the sheet, which at the first height reaches below the screen. They now use `SheetVisibleFrame`, the frame every other fixed-height sheet uses, so the scroll area ends where the sheet meets the screen edge and grows when the sheet is pulled up. The heights, dragging and closing are unchanged. The adaptive sheet inventory entry is updated; the README overview is unaffected. Checked in Chromium with a mouse, a keyboard and touch. Not checked in Safari, on a physical phone or in the native apps.
