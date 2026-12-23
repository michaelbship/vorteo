### Features

- With a theme that draws a docked frame, the buttons of compact headers are squarish outlined frames inside full-size touch targets, in place of the round islands. Other themes are unchanged.

## Maintenance review

App only; no setting. A compact header already owns the look of its icon buttons through `IconButtonChromeProvider`; it now asks whether the theme's chrome is docked (`useIsDockedChrome()`) and provides the framed scope for a docked theme and the island scope otherwise, so this is paint that follows the theme's frame, like the boxes of the docked sidebar. A theme that only asks for outlined controls keeps the islands. Under the framed scope a header toggle button asks for the inset frame drawn as its child inside a 44 px target; every other consumer of the shared icon chrome draws a visible outline itself, which is the default, so no caller can end up as a bare target. A stock theme takes the island branch and renders as before. One case, in a file of its own, checks the scope for a docked and an undocked theme. Updated the "Layout settings" inventory entry, which describes the compact layouts. README overview and onboarding are unchanged. Source only; not published or installed.
