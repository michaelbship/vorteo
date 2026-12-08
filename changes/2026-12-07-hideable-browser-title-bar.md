### Features

- Vorteo installed as an app from Chrome, Edge or Brave can hide the browser's title bar with the browser's own Hide title bar button. Vorteo's top row then becomes the top of the window, clear of the window buttons, and its empty part moves the window. Settings > Interface, in the Layout group, shows the current state and where the button is.

## Maintenance review

Added the hideable browser title bar to the interface inventory. The manifest gains `display_override: ["window-controls-overlay"]` in place, with `display: "standalone"` and the portrait orientation unchanged for phones and browsers without the overlay; `index.html` keeps linking the same manifest file. The browser's title bar geometry feeds the existing window chrome obstruction used by the Electron app, so the sidebar toolbar and content row inset themselves; Electron's own chrome takes precedence. A page cannot switch the overlay, so the Settings row reports state instead of offering a toggle. The icon generator now copies the linked manifest instead of the alphabetically first one, which would have dropped this field. Window chrome tests cover the insets, the state reading and the manifest; they fail without the change. No wire change. README overview and onboarding are unchanged.
