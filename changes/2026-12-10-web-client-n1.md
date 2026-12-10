### Fixes

- The app downloaded the full provider catalog again for every provider announcement from the host, about once a second, because a connection adopted from a startup probe was not in wire provider-snapshot mode. Probe and runtime connections now share that setting, and an announcement whose catalog is already shown is applied only when its "updated" time has moved a minute ahead, so the catalog is fetched once per real change and the model pickers no longer re-render on every announcement. The one-time migration of legacy model favourites now reads the catalog through the same decoder as the rest of the app, so it names migrated profiles from the catalog on these connections too.

## Maintenance review

Client-only change to the app's connection configuration and provider-snapshot push handling, with one test for each; the feature inventory, README overview and onboarding are unchanged.
