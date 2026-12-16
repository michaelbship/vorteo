### Fixes

- Recover the Lab interface automatically when its old web server exits after the restart deadline.

## Maintenance review

- A timed-out launcher stays under supervision until its exit. The existing retry path checks that live mode is still wanted before starting a replacement. A delayed-exit regression reproduced the lost restart.
