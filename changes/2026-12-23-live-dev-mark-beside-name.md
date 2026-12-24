### Improvements

- In Live dev, a small mark beside the installation's name replaces the floating button while the page is healthy. Hovering over the name says which build it is and its commit. Pressing it shows which interface this tab uses, switches between Live dev and Static, and opens updates or the installation type. Warnings and the safe interface keep the floating button.

## Maintenance review

Updated the Live dev mode inventory entry and guide. The coordinator's marker is unchanged, so a page that cannot start keeps its way to the static interface. `live-dev-identity.browser.test.tsx` covers the hover and the panel that replaces it, at desktop width, because the tests stub out the phone's bottom sheet. README overview and onboarding are unchanged.
