### Fixes

- On a touchscreen laptop, a tablet with a mouse or trackpad, or a narrow window, pointing with the mouse now shows tooltips again, and on wide screens the workspace row's hover card too. A finger's tap does exactly what it did before.

## Maintenance review

Updated the Touch access and Home Screen behavior entry. Tooltips and the hover card used to switch off for the whole screen whenever it reported a touch pointer (`any-pointer: coarse`) or the window was narrow; they now decide per pointer event, through a shared `isMousePointer` check. The workspace hover card stays off in narrow windows, where the sidebar covers the screen. On touch-capable screens the card also ignores the focus a finger's tap gives the row; only keyboard focus opens it there, as before the change only a mouse could. The tooltip unit test gains a case for a mouse and a finger on a touch-capable and on a narrow screen. Interface only. README overview and onboarding are unchanged.
