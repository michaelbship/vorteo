### Features

- A Build queue card beside each conversation shows every connected environment's heavy-job queue as a timeline while something runs or waits: the running job on a shaded band, the waiting line in turn order below a dashed divider, why the first in line waits, how many threads the line holds up, and which thread started each job. Tapping a job opens its thread.
- `scripts/heavy-job.mjs` records the thread that queued each job and keeps a `heavy-job-status.v1` status file current in its queue directory, including the memory guard's reason and Factory gate reservations; `status --json` prints it. A failed write never fails a job.
- The daemon answers the owner-only `heavy_jobs.get_status` request, gated by the optional `heavyJobStatus` feature. It only reads the status file: it refuses anything that is not a plain file before opening it, caps it at 1 MiB, ignores a file from before the last boot, drops jobs whose process has ended, and shares one time-limited read between connections.

### Known limitations

- Copies of the queue script from before this change do not write the status file, so their jobs appear only once a newer copy writes it.

### Maintenance

- Test daemons use their own heavy-job queue folder instead of the developer's.

## Maintenance review

Added the Build queue card to the inventory under projects, devices and interface, and documented the status file in the heavy-job queue section of the development guide. README overview and onboarding are unchanged: the card serves Vorteo development with the heavy-job queue.
