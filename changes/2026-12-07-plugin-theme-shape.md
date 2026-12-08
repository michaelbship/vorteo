### Features

- Plugin themes can make the desktop chrome more compact: smaller tabs, toolbar and sidebar buttons and split buttons, and tighter corners. Phones and narrow windows keep the large touch sizes, and compact sizes grow when the interface text is enlarged.

## Maintenance review

Plugin SDK and app only; no protocol, daemon or storage change. Added the "Plugin theme sizes" inventory entry and the shape fields, each documented by exactly what it moves, in the SDK, the plugin guide and the public reference; the design and Unistyles guides describe the shape path. Shapes are validated with bounds (24px floor, 28px header minimum, nothing larger than the default), unknown shape fields are dropped, and an undefined field keeps its default. `resolveThemeShape` gives the theme slot and `useThemeShape()` the same shape: the default on touch, and on pointer layouts the theme's shape with heights grown by the interface text size. One case in the plugin theme test covers the bounds and the undefined field; one in the appearance test covers the slot shape, touch and text-size growth. README overview and onboarding are unchanged. Source only; not published or installed.
