### Improvements

- The System Mechanic offers, once per version, a short note for Vorteo's shared agent instructions so every agent asks in Open questions, keeps its checklist and journal, and publishes what the owner should see. You approve the exact text before it is added.

## Maintenance review

Updated the Vorteo System project entry and the Optimizer section of the System project guide. The installation client gains the read-only `prepare-instructions-section`, which reads only the shared instructions and reports whether the marked note is current, missing, out of date or damaged; a note the owner edited counts as current. Submission stays with Builds through the existing owner-approved instruction request. One test in the existing agent instructions suite covers that a present note is never proposed again. Existing Mechanics keep their stored charter. README overview and onboarding are unchanged.

Review fixes (2026-12-08): key files go under `$PASEO_HOME/dashboard/keys/`, created by the owner; the Mechanic lists only the settings file's top-level names; only the owner's answer to its own open question counts as approval; it asks at most once per version, with a stale request resubmitted through Builds; `--output` writes only a new owner-only file and fails when there is nothing to propose (failing-first test in the same suite); an update shows the section it replaces; the note falls back to asking in the reply when update_questions is unavailable and no longer forbids file paths. The docs say a Factory-adopted Mechanic has neither duty, and the inventory marks the change as awaiting publication and installation.
