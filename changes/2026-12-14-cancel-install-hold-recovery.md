### Fixes

- A Host update that was dispatched no longer runs and holds new messages without end when another writer of the shared lifecycle journal, such as service maintenance, saves a record meanwhile. The restart queue read any difference between the journal and its own copy as a lost dispatch, so every deadline path returned early. It now reads the journal again and ends ownership only when the job's own revision or status changed.
- An upgrade stops waiting for a restart-queue Host job that has not finished within the build deadline plus an hour: it ends the job as far as its phase allows, releases the hold on new messages and fails.
- Cancel install after the new Host release is selected no longer skips interface publication. The Host restart job is left to finish and record its own outcome; the upgrade stops following it, releases the hold and says what state the Host is in.
- Cancel install answers within five seconds when the Host accepts the connection and then stalls, and the "has not confirmed" sentence is read from the restart job on each reply instead of being stored, so it goes once the hold is released.
- A release upgrade cancelled after its approval is not offered again by the update check, so an automatic policy no longer approves it a second time.
- A cancelled upgrade no longer has Dev build keys written back to its record, and a detached Host build that outlives a cancel holds the upgrade queues until it reports or its deadline passes.
- Known limitation: no single cap yet releases the hold ten minutes after it began in every phase. A hold while turns finish still follows the finish-turns deadline setting, and a dispatched update can hold through three ten-minute phases.

## Maintenance review

Fixed the restart queue's ownership check for a dispatched Host update against other writers of the shared journal, with a case that writes a foreign record after dispatch and expects the hold released and the job failed. Added the upgrade's own Host step deadline, the changed Cancel install behaviour once the Host release is selected, the bounded hold release, the projected hold warning, the update check's treatment of a cancelled approved upgrade and the build gate. The release updates section of the installation reference describes them; the Installation waits entry of the customizations inventory is unchanged. README overview and onboarding are unchanged.
