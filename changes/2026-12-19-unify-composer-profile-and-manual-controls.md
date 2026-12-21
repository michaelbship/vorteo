### Added

- Open one composer control to choose a saved profile or adjust account, model, effort, and permissions manually. The existing Node picker stays available in the chooser.
- The Profiles menu shows the active account's session, weekly and model limits where available, with the next account or wait time when the order applies. Open account order from the menu.
- A profile selected for an existing thread can use its next model in another provider family when the earlier models have no eligible account.

### Fixed

- Keep the chooser scrollable in a narrow desktop pane, using the scroll view for the actual popover or bottom sheet.
- Recheck profile Node access and the draft's Node selection before sending a new-workspace launch.
- Keep the active thread's Nodes read-only when live edits are unavailable.
- Re-pin a Node's certificate separately from attachment changes waiting for Apply.
- Keep manual feature edits by clearing the draft's selected profile and retaining its other settings.
- A manual setting change from the owner's app clears the saved profile on an ordinary thread. Supervisors and agent-created workers keep their profile.
- Restore the remembered draft profile when the shared library maps its earlier ID to an available profile.

## Maintenance review

Tests cover applying Home and Node choices to a thread, keeping its draft selection separate, and replacing stale Node options before dispatch.

The Node browser fixture models an asynchronous Host update so it can verify re-pin and the later Apply separately.

Switch tests cover exhausted and absent accounts, saved supervisor settings, and both access limits on the routed model.

Tests cover the owner app clearing the binding, a command-line edit keeping it, and a service request refused before any edit.

The composer uses the new panel on Hosts that advertise profile-switch routing and sends Manual choices through the existing draft controls. A routed owner switch preserves the thread's Nodes and checks the selected model's settings against the creator and caller limits. Automatic recovery still uses its existing cross-provider admission and settings mapping. Browser coverage exercises profile and Manual selection, re-pinning and applying a Node change. The composer entry point, optional routing fields, and supporting changes are kept together for separate review.

- The chooser's ring uses the account and model usage reading the rest of the app shows.
- Tests: a profile switch that asks for account order, or claims the owner's pick, is refused unless the owner's app sends it with a profile and no dry run; no account fact is read (`session.profile-route.test.ts`).
- Tests: a routed switch never moves to a pay-per-use gateway the profile does not name when the subscription is out, and moves there when the owner picks it (`switch.test.ts`).
- The multi-limit browser test keeps its existing badge case (exact badge text, the model-cap icon, credits and no overflow at phone width) beside the new route strip case.
