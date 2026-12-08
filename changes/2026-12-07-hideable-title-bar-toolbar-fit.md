### Fixes

- With the browser's title bar hidden, the sidebar toolbar moves buttons that no longer fit beside the traffic lights into its menu instead of letting the menu button spill past the sidebar's edge.

## Maintenance review

The hideable browser title bar entry is unchanged in scope: the sidebar toolbar now subtracts the traffic-light inset from its width when it chooses which optional buttons to show, taking the smaller of that and its measured fit. Other layouts compute the same fit as before. Seen in emulated overlay pictures at 1440 pixels wide. No wire change. README overview and onboarding are unchanged.
