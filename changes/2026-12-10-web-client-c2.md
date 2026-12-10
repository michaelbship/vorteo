### Fixes

- The web sidebar rebuilt every workspace entry, and so re-rendered every row, on each agent update, because the scheduled-workspace states and the entries decorated with them were new objects every time. Both now keep their previous identity while their contents are unchanged, so an unrelated agent update no longer re-renders sidebar rows.

## Maintenance review

Client-only identity preservation in the scheduled-workspace provider and the sidebar model, with the same contents as before; feature inventory, README overview, and onboarding are unchanged.
