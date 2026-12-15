### Fixes

- The Host stops a legacy Dev container with `docker container stop -t 90`. Docker 24 and earlier reject the long `--timeout` spelling, so every Host-issued stop failed there with "The local Docker operation did not complete".

## Maintenance review

- Scope covers the stop calls in `packages/server/src/server/execution-installation` and their tests. Found by running the lifecycle against a real Dev image on Docker 24.0.5; the unit tests use a fake Docker and could not catch it.
