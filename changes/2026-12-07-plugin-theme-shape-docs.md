### Documentation

- The plugin theme size reference lists every place the header height applies, and explains when the sidebar toolbar line meets the page header line.

## Maintenance review

Documentation only. `headerHeight` also sets the header row of full-screen pages on desktop through the page header height; the SDK, `ThemeShape` and the public reference now say so. The sidebar toolbar row is `sidebarControlHeight` plus 4px while page headers use `headerHeight`, so their rules line up only when the header is 4px taller than the sidebar controls; the reference, the SDK and the "Plugin theme sizes" inventory entry state it, including the 4px step Paseo's sizes leave. No behaviour change. README overview and onboarding are unchanged. Source only; not published or installed.
