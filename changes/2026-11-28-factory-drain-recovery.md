### Fixes

- Continue draining or resuming the other Factory projects when one Lean project cannot stop or resume. The affected project stays paused and retains its drain for retry.
- Attempt runner cleanup even after a stop error and retain the lease if a launched runner’s stop cannot be verified.
- Keep the owner view and rehearsal loop available when the observation history cannot be read or written.

## Maintenance review

The project service tests cover failed cleanup, repository validation, and runner startup during a drain, including recovery on the next resume.
