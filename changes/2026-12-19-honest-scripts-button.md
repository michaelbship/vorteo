### Fixes

- The workspace Scripts button no longer shows a split-button chevron when the whole button only opens the Scripts menu. One script still runs directly from its own button; several scripts share one honest menu trigger.

## Maintenance review

Scope: `workspace-scripts-button.tsx` and its test, which now checks that the menu trigger shows the play icon and no chevron. The single-script direct-run button, the menu contents, sizes and colours are unchanged. The inventory is unchanged: no feature was added or removed.
