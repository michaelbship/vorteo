### Interface

- On a phone, tapping a row in a scrolled list, such as the newest command or a time zone, opens the row you tapped. It could open another one, because the list jumped to its top as the finger lifted.

## Maintenance review

Scope: the web build of the Gorhom patch, `useScrollHandler.web`. Below its tallest height a sheet holds its list, and on touch end the library scrolled a held list to 0 before the browser sent the click. It now returns the list to where the touch found it, which is what the library already does on native. A touch that starts while the list is free behaves as before. The phone cases in `demo-checklist.spec.ts` gain one test that taps a row of a scrolled picker; it fails without the change. The adaptive sheet inventory entry is updated; the README overview is unaffected. Checked in Chromium with real touch input. Not checked in Safari or on a physical phone.
