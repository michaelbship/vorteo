### Fixes

- A sidebar workspace row's menu button is always shown after the row's marks on mouse and trackpad layouts, drawn quietly until the row is hovered. It no longer covers the mark furthest right, which could not be read or pressed while the pointer was on the row, and nothing in the row moves on hover.

## Maintenance review

Updated the Environment-aware project organization entry under Projects, devices and interface: the menu button no longer overlays the trailing marks. The placement moved into `workspace-menu-reveal.tsx` so a component test can press the mark beside the button in a real browser; the fade that blended the button over the marks is no longer used on workspace rows. Updated the disabled Standing browser spec's expectations to match. Touch layouts are unchanged: phones and touch-mode rows show no button, and status-grouped rows on a wide touchscreen keep their 44px place. Interface only. README overview and onboarding are unchanged.
