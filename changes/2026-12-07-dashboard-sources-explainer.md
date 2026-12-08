### Improvements

- When no optional Dashboard source is set up, the Dashboard says so and offers a short explanation of what sources are and how one is set up, instead of only "All sources reporting".

## Maintenance review

Updated the Installation dashboard entry and the protocol compatibility guide. Dashboard samples gain an optional `namedSources` list, sent by daemons that advertise `dashboardNamedSources`; older daemons and clients are unaffected. The explanation names only the kinds of service. Builds on the change that stops warning about sources never set up. README overview and onboarding are unchanged.

Review fixes (2026-12-08): the explanation says repositories use the daemon's GitHub sign-in, that only the newsletter and analytics sources need a key file, that a new source appears at the next hourly collection, and that an agent on this installation (not only a Host) can help. The inventory entry says so and marks the change as awaiting publication and installation. The app case table keeps the four cases that carry risk.
