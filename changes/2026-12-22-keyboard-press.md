### Interface

- On a phone with the keyboard open, "Open menu" and other controls respond to the first press. The layout used to move back as soon as the editor lost focus, so the release landed on something else and the press was lost.

## Maintenance review

Scope: the web keyboard viewport in `vorton-web.web.ts`, which now keeps the shell in place from mouse down until the click has been delivered. The loss was reproduced in Chromium with a mouse and with a touch tap, using a simulated keyboard. The touch tap failed before the thread text selection change too; that change removed the pointer capture that had hidden the fault for a mouse. One browser test covers the rule. Updated the floating navigation inventory entry. Not checked on a physical phone or in Safari.
