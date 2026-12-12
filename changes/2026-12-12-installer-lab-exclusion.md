### Fixes

- Keep a full installer upgrade and a Lab self-update from switching releases at the same time.
- Let the installer end a stalled Lab update when the coordinator is down and no build or handoff is active.
- Preserve an external release choice during rollback and name both releases when rollback restores a previously split installation.

## Maintenance review

The installation guide and customization inventory describe installer recovery, release selection checks, and rollback outcomes. The README overview and setup steps are unchanged.
