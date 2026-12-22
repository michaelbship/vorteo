### Fixes

- When the sidebar is filtered to hosts that return no projects, it names those hosts and offers All hosts instead of a generic empty message. While a selected host is still loading, the sidebar shows its loading rows.

## Maintenance review

Scope: `sidebar/empty-states.tsx` and one jsdom case in `sidebar-workspace-list.test.tsx` (loading first, then the host's name and All hosts, which clears the filter). Added the "Empty host filter" inventory entry. The loading flag comes from the existing sidebar model, so this does not depend on the directory retry work.
