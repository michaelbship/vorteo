### Fixes

- A folder row in Add project no longer puts its Add button inside the row's own button on web. The row stays one press target, and the keyboard and screen readers get the row and Add as two separate buttons.

## Maintenance review

Scope: `add-project-flow-projects-folder.tsx` and a new jsdom test that fails on the old row with a button inside a button. Native rendering is unchanged. The Projects folder inventory entry is unchanged because the feature is the same; this is a markup fix. Not checked in a browser. The test mounts the row in jsdom and watches the console for the nested-button error: the testing guide prefers no mounting, but this is the failure that broke before and only a mounted row shows it.
