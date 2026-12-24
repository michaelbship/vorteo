### Improvements

- Factory cards list only real Factory roles under Crew. Other long-lived workspaces, such as Vorteo System workspaces no role uses and older Factory controllers, stay in the project's own list.
- Removed the hidden Standing flag from stored workspaces. Protected workspaces and schedules behave as before, and older apps and Hosts keep working.

## Maintenance review

Retired the workspace `standing` flag. The daemon no longer stores or sends it (`workspace-registry.ts`, `workspace-lifecycle/policy.ts`, `ensure-system-project.ts`, `session.ts`); system workspaces keep their archive, rename, move and unprotect refusals through `systemMembership` and `protected`. The app no longer reads it: `splitFactoryWorkspaces` and `factoryChips` show only the roles a Factory reports, and a system workspace no role claims stays in its project's list. `COMPAT(workspaceStanding)` keeps the wire field optional, protects a workspace when an older client marks it Standing, and lets stored records and cached rows that carry the flag load. Protected, schedules and archive blocking are unchanged. README is unchanged because its overview does not describe crew membership rules.
