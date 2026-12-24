### Maintenance

- Added a check that turning delegation off on a saved profile reaches the threads it starts.

## Maintenance review

Added one case to `profile-route-launch.test.ts`: a saved profile with `delegation: "off"` goes through `projectLibraryToProviders`, launches a thread, and the thread's frozen profile, delegation check and instructions all say delegation is off. It passed without a server change, so the field survives the conversion from the saved list. No behaviour change. README is unchanged.
