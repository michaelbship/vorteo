### Fixes

- With the browser's title bar hidden, the workspace's top-right buttons and the compact header of a narrow window also stay clear of the window buttons, and the line under the sidebar toolbar keeps its full width.

## Maintenance review

Extended the hideable browser title bar entry to cover the workspace's shared top-right toolbar, which now shifts left by the browser's buttons and reserves that width in the tab row, and the compact header, which insets only in a browser app window with its title bar hidden so phones and the Electron app keep their layout. The sidebar toolbar now takes the traffic-light inset inside itself, so its bottom rule spans the card. Checked against emulated overlay pictures at wide and narrow widths. No wire change. README overview and onboarding are unchanged.
