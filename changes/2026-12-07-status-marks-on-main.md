### Fixes

- The workspace hover card and the Factory runner tooltip draw each status with the same mark as the sidebar row it explains.

## Maintenance review

Merges upstream main, including its workspace hover card (#862), into the status marks. The card's status lines and the runner tooltip's in-flight ring now draw `StatusMark`, because the separate dot colours they used were folded into the shared marks. The sidebar's per-mark hover hints stay silent inside the hover card, as upstream's design rule asks, and the environment icon no longer carries its own hint. Conflicts in the footer card shell, environment icon, lifecycle indicators and lucide test stubs take upstream's version, keeping only the footer count's hint and the lifecycle indicators' one-line descriptions. Inventory and README are unchanged by this merge.
