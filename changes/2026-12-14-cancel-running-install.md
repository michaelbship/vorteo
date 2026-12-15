### Improvements

- Add **Cancel install** to a release or source upgrade that is approved or running: in the Host's System details, in Updates, on the sidebar install row and on a source upgrade's row. One confirmation, then the install stops at whatever step it is in. Finished steps stay, unfinished ones are marked skipped, nothing is rolled back, and the upgrade's detail names who cancelled.
- The coordinator handles the cancel in its own process (`cancel-running`) and restarts neither itself nor the Host. It ends the upgrade's Host restart job and releases the hold on new messages before it answers. A job that has not dispatched is cancelled like a queued restart. A dispatched one is marked failed and no longer followed, and the upgrade's detail says the Host step may be half done and to run `vorteo doctor`.
- At a safe pause the same button replaces **Cancel remaining steps**. Coordinators report `cancelsRunning`; older ones keep the previous button.
- A Host agent under full maintenance delegation ends a running upgrade the same way with `management-cancel`.
- Known limitation: Cancel install is refused, with a sentence that says when to try again, while the installer engine replaces the Host of an installation without Host source updates and while the coordinator handoff runs. Neither process can be stopped from the coordinator, and neither holds new messages.
- Known limitation: a build or a Dev replacement already running when the cancel lands is not interrupted. It runs out, its result is dropped, and no other upgrade starts until it has.

## Maintenance review

Added Cancel install for a running release or source upgrade: the `cancel-running` owner decision, the `cancelsRunning` status flag that gates the button, the restart queue's cancel of an upgrade's Host job in any phase with an immediate hold release, and the same cancel for a delegated Host agent through installation management. The Installation waits entry of the customizations inventory and the release updates section of the installation reference describe it. Two coordinator cases cover a Host job waiting for turns and one that is activating, with the refusal for an upgrade that is not installing, and one interface case covers the gated button. README overview and onboarding are unchanged.
