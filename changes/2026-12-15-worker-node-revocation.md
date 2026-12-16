### Fixes

- Removing a Node from a supervisor now revokes it through closed threads, even if the supervisor regains access before a worker reopens.

## Maintenance review

Live and stored descendants use the same parent checks for removal and certificate changes. Sharing preserves a worker’s explicit Host exclusion. The worker access test now covers closed supervisors, intermediate workers and reopening after revocation.
