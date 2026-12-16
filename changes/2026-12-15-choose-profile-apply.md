### Features

- Choose profile has one Apply button. On a running thread, checking or unchecking a Node, choosing an account or profile, and turning browser access on or off are choices until you press Apply; a line beside the button says what it will change, and the button is disabled while nothing differs from the thread as it is.
- Browser access moves from the composer bar into a card at the foot of the Profile column.
- Manage profiles moves to the lower left of the panel.

## Maintenance review

- Scope covers `packages/app/src/agent-profiles/account-preset-menu.tsx`, a new `browser-access-card.tsx`, the composer's agent controls (the toolbar browser switch and its test are removed; the feature lookup stays) and one end-to-end spec file. No daemon or protocol change.
- Before, a Node toggle on a running thread was sent the moment it was clicked, with nothing to say it had been, while a profile needed its own button in the Profile column. Now the Node choice is held locally and sent with the rest on Apply: Nodes first, then browser access, then the profile switch, so the thread's own settings are in place before a switch carries it to another account. A refusal from the Host leaves the choices in place and reports the error.
- Accepting a changed Node certificate (Re-pin) is still sent at once, for the Nodes the thread has now. It is a trust decision and is not bundled with other pending choices.
- The inline picker on New workspace is unchanged: it has no running thread to apply to, so it keeps no footer and its choices take effect as the draft is edited.
- The Apply button keeps the old profile button's test ID, so the specs and helpers that pressed that button press Apply. Where specs expected the button to be absent with nothing to apply, they now expect it disabled; three label expectations and one about Manage profiles on a narrow screen follow the change.
- Verified: app typecheck, full lint, and the agent-profiles, composer and task-environments unit suites. Not verified: the end-to-end specs were edited but not run, and the panel has not been exercised in a browser.
- Second commit, from the owner's look at it on M5. The title is larger, sits on the columns' left edge and has room around it; Manage profiles is outlined and lines up with it. The Nodes column is narrower, the Profile column is the same width as the Account column, and profiles are listed one per row on a wide screen (the compact sheet keeps its two-up grid). The inspected account's usage moves to the Profile heading's upper right on two lines: what is left with its meter, then when it resets. Browser access uses the shared select field instead of a button that opened a menu. Apply is larger, with more room above it.
