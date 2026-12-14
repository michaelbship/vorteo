### Features

- See running and waiting build jobs beside the conversation. A job can link to the thread that started it.

## Maintenance review

The queue script writes an atomic status file and the daemon exposes a bounded read behind daemon read permission. The reader keeps surviving foreground groups visible and refreshes recovery status after the slot clears. The app shows a shared queue once, then resolves job links against the connected thread directories. The read-only feature leaves job admission and ordering to the existing queue. Updates the development guide, inventory and README overview.
