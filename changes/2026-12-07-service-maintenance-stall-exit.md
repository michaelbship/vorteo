### Fixes

- A System services maintenance request that could not be checked three times, and so never started, is withdrawn with that reason instead of waiting forever. It no longer holds every Host and Dev restart behind it.
- While settings are locked, System Health counts such a request once instead of twice.

## Maintenance review

Updated the Maintenance progress entry. Coordinator only: a stalled pending or approved request without a reservation takes the existing cancel transition to rejected, and the public summary's `attention` counts only a stalled approved request. No protocol change. Needs a coordinator update to take effect. README overview and onboarding are unchanged.
