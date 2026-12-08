### Improvements

- When no optional Dashboard source is set up, the Dashboard says so and offers a short explanation of what sources are and how one is set up, instead of only "All sources reporting".

## Maintenance review

Updated the Installation dashboard entry and the protocol compatibility guide. Dashboard samples gain an optional `namedSources` list, sent by daemons that advertise `dashboardNamedSources`; older daemons and clients are unaffected. The explanation names only the kinds of service. Builds on the change that stops warning about sources never set up. README overview and onboarding are unchanged.
