### Features

- In Appearance, the Layout section now follows Theme directly, ahead of Fonts.

## Maintenance review

App only. One block moves in `appearance-section.tsx`: the Layout section, with its heading and Reset, Content width, Browser title bar and the layout rows, now sits between Theme and Fonts. Nothing inside a section changes, and no other section moves. This is visible with nothing set, on every theme. No test: the page's order is not behaviour a caller depends on, and the settings search suite still lists every section once. Updated the "Layout settings" inventory entry. README overview and onboarding are unchanged. Source only; not published or installed.
