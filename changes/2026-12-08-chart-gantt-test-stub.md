### Fixes

- Browser tests no longer fail to load on a first run in a fresh checkout: the icon stand-in used by tests now includes the Build queue card's icon.

## Maintenance review

Test support only. The Build queue card imports the ChartGantt icon through the task card icon helper, and the test stand-in for the icon library did not export it, so the browser runner's dependency scan failed on a cold cache and passed on a second run. No inventory entry changes: no shipped behaviour differs.
