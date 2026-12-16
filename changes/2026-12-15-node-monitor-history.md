### Features

- The Mac Node menu remembers which of Stats, Jobs, History and Preferences you leave open. The headers show resource use, power, queue state, job outcomes and enabled settings.
- History shows the last 20 completed jobs and opens a searchable audit window that checks the signed records against the local checkpoint.

## Maintenance review

- The scheduler adds runtime in milliseconds to job exit metadata and marks cancellations that finish in the queue. Existing receipts remain readable. Older jobs show elapsed time including queueing.
- The Mac monitor reads the local audit file and runs the installed Node verifier only when the audit window opens or refreshes. It keeps the process log separate. No Host or network protocol change.
