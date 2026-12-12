### Fixes

- Workspace row menus stay visible after the trailing marks on mouse and trackpad layouts. The dots are dimmed at rest and fully visible on row hover, on keyboard focus, and while the menu is open. The adjacent schedule badge stays reachable. In the narrowest expanded rows, the menu appears over the end of the workspace name on hover or keyboard focus. Below 280 pixels, the row omits service, checklist, and activity marks to keep the fixed controls reachable. The hover card keeps those details available, and the accessible row name includes the hidden checklist progress.

## Maintenance review

Updated the Environment-aware project organization entry and the Standing overview in the README. The menu and its backdrop now have a dedicated slot, so workspace rows no longer need a scrim over their trailing marks. The Chromium component test exercises keyboard activation and access to the fixed controls in crowded rows on both sides of the width cutoff. The existing Standing spec retains its context-menu checks.

The compact project flyout uses the sidebar's live title and status measurements. The portal fixture verifies the flyout's indentation budget at the largest interface text size.
