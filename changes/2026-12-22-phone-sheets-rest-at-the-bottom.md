### Interface

- In a phone browser, sheets such as Tidy folders, Import session and Task details open at the bottom of the screen again. They could stop too high, with their buttons halfway up and an empty area below.

## Maintenance review

Scope: the web build of the Gorhom patch. The library's hosting container is `overflow: hidden`, which a browser still scrolls when a control inside takes focus. A dialog takes focus while its sheet is below the screen, so the container scrolled, and the part of the sheet kept below the edge for its taller height left room for it to stay scrolled. The container is now `overflow: clip` on web, which nothing can scroll. That covers every sheet and every way of focusing. Native keeps `hidden`. The phone task-sheet case in `demo-checklist.spec.ts` now also checks that focus is in the sheet and the sheet rests on the bottom edge; it fails without the change. The adaptive sheet inventory entry is updated; the README overview is unaffected. Checked in Chromium. Not checked in Safari or on a physical phone. Every browser that can start the app knows `clip`: Safari has it from 16, and the app needs 16.4.
