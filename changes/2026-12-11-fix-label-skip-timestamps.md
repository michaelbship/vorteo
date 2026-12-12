### Fixes

- A resend of labels a running thread already had was still saved and broadcast, because the skip compared the thread's activity times, which every streamed event advances without a save; old clients resending open-tab labels of working sub-agents therefore kept the storm going. The comparison now leaves out those two times and requires the stored record to be no older than the thread's last broadcast, so resends to a running thread save and broadcast nothing while a record that a stale write put back is still repaired.

## Maintenance review

Scope: the daemon's check of whether a label resend can be skipped; wire formats are unchanged. The feature inventory, README overview and onboarding are unchanged.
