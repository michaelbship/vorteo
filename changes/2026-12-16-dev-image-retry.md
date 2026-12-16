### Fixes

- Give Docker time to save large legacy Dev containers. After a lost reply, retry removal with the verified recovery image without repeating the transfer.

## Maintenance review

Checked Docker image identity, the stopped container and its original layers before recovery. A changed tag or missing evidence blocks deletion. The wizard and Node setup steps are unchanged.
