### Fixes

- A System services maintenance request that could not be checked, and so never started, is withdrawn with that reason instead of waiting forever. It no longer holds every Host and Dev restart behind it. A busy native read does not count as a failed check, and an approved request gets half an hour of failed or busy checks before it is withdrawn.
- While settings are locked, System Health counts such a request once instead of twice.

## Maintenance review

Updated the Maintenance progress entry. Coordinator only: a stalled pending or approved request without a reservation takes the existing cancel transition to rejected, after the wait following its last check, ahead of the service work gate, one write at a time, with a progress log line. Deferral refusals reschedule without counting; an approved request is withdrawn after thirty minutes of failed or deferred checks, measured in the coordinator's memory from the first one and forgotten once the request leaves pending or approved, without a completed inspection. The public summary's `attention` counts only a stalled approved request. No protocol change. Needs a coordinator update to take effect. README overview and onboarding are unchanged.
