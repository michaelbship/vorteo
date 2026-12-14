### Fixes

- A development build of the web client no longer grows until the browser tab crashes. React's development build recorded a browser performance entry for every rendered component and the browser never cleared them; the web client now turns that logging off before React loads, and drops any such entry that is still attempted. To see React's Components and Scheduler tracks while profiling, set `localStorage` key `vorteo.reactPerformanceTracks` to `1` and reload.

## Maintenance review

Development web and Electron bundles only: one new web-only startup module called from the early polyfill entry, with a no-op on native and one test that renders through the installed React; production builds are unchanged, and the feature inventory, README overview and onboarding are unchanged.
