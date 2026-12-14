### Features

- Optional: the Build queue card can show a heavy-work queue that admits several jobs against a processor budget. Such a queue writes the same status file with a budget, a hold on new work, cores per job, typical run lengths and whom each job waits behind; the card then shows a bar of cores in use against the target, the hold, the reason the first job waits (processor room, other apps, held by the line, after a restart, measuring) and a dashed outline to each running job's usual end. A private `heavy-jobs.json` in the daemon's home (owned by its user, not writable by others) can name that queue's status file; without it the card reads Vorteo's own queue folder.

## Maintenance review

Extended the Build queue inventory entry and the heavy-job queue section with the optional processor-budget format and the private settings file. README overview and onboarding are unchanged.
