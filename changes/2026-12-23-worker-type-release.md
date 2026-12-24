### Fixes

- A worker launch that names a provider type and then fails no longer leaves that account looking busier than it is for the next launches.

## Maintenance review

`placeByHeadroom` now returns the chosen account with a `release`, and `accountOfType` ties it to the launch request through `holdWorkerSpread`, so the existing catch in `createAgentCommand` gives the place back when the launch is refused or fails before registration. The test helper gained a way to fail a launch after routing. No wire change. README is unchanged.
