### Fixes

- The menu button on a sidebar workspace row no longer covers the mark furthest right while the pointer is on the row. Every mark stays visible, explains itself on hover and can be pressed, including the scheduled and paused marks that open Schedules. The button now has its own place at the row's edge, which takes 24px of the row on mouse layouts.

## Maintenance review

Updated the Environment-aware project organization entry: the workspace menu button keeps its own place on every layout and no longer covers the task flower or any other mark. Interface only; no server or protocol changes. The placement moved into its own module with a component test that presses the mark beside the menu button in a real browser; the fade that blended the button over the marks is removed from workspace rows. Updated the Standing browser spec, which is currently disabled, so it no longer expects the overlap. Checked project, folder and section heading rows: their hover controls already have places of their own and cover nothing. Touch layouts are unchanged. README overview and onboarding are unchanged.
