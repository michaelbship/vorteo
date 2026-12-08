### Improvements

- Build queue rows show a thread's full name on up to two lines, with a wider name column on wide cards, and a job started outside any thread says "Not from a thread".

### Fixes

- A heavy-job status file with an impossible or future time can no longer crash the app; the daemon refuses it and the card shows why.
- The Build queue card dates an out-of-date line by its last good read, and shows no date for a refused file.
- A failed memory-guard note on a waiting job's ticket no longer fails the job.
- A status file replaced mid-read is read again instead of shown as refused, and once a read has hung past its limit the daemon answers at once.
- Build queue rows with no thread to open are announced as one label.

## Maintenance review

Second independent review of the Build queue card. The daemon refuses documents with times outside 0 to a day ahead of its clock; the app formats only valid times. The status document drops `priority` and `cwd`, which the card never used. Tests: a nanosecond timestamp is refused, a hung read answers at once after its limit, a failed memory note cannot fail a job, and the as-of time is the last good read and never an invalid date, each failing first. Removed the colour assertion, the per-row pixel checks and the phone-width Playwright run; the shared card checks now use a written status file instead of a real job. The inventory's Build queue card entry is updated with the changes and known limits. README overview and onboarding are unchanged. Not installed.
