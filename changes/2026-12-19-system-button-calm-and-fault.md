### Interface

- The sidebar's System button reads "System" with a calm mark while only decisions wait for you (a Vorteo update to approve, a restart or an instruction to approve, jobs with nothing failed), and "System needs attention" with the warning icon when something has failed or is in recovery. Both open System health; the collapsed rail shows the same two marks.

## Maintenance review

Built on the existing System button; there is no System card. Scope: `isSystemHealthFault` and `systemAttentionSummary` in `health-model.ts` (any item kind it does not name counts as a fault, as do Health rows it does not list; a failed update is read from the update's status), and the two states in `execution-installation/panel.tsx`. The count badge keeps its look in both states. Tests: the guard cases for zero, calm decisions, a failed job, a job in recovery, a failed update, an unknown item and unlisted rows. Updated the "System status and restart controls" inventory entry.
