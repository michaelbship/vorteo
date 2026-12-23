### Improvements

- Dropped hard borders from floating panels and thread hover cards on classic themes while keeping Strata unchanged.
- Refined top-right header button spacing, folded card titles and hints, renamed Open questions to Questions with answered-thread markers, and added a full-view button for Questions.
- Added a real gradient edge fade for collapsed messages, double-click inline renaming for folder sidebar rows on classic themes, removed the Host and Legacy container switches from profile settings, dropped redundant settings group headings while keeping Save changes in view on Profiles, reworded the account letter option as Usage tile letters, moved Notifications first on Chat & Input settings, gave About & Help its own settings section, and flattened Host & Updates.

## Maintenance review

Interface-only changes in `packages/app` and Playwright settings selectors covering floating panel styles, thread hover cards, header spacing, folded card headers, Questions naming and full-view trigger, collapsed message gradient edge fade, double-click sidebar row rename, and settings page reorganization (removing Host/Legacy container switches from Profiles, dropping settings group headings, keeping Save changes in view, rewording Usage tile letters, ordering Notifications first on Chat & Input, giving About & Help its own settings section, and flattening Host & Updates). Playwright e2e selector updates (`settings-system-more` and `owner-access-lock`) are unverified until a release smoke runs. No server, protocol, or stored data changes.
