### Features

- Sub-agent lists show what needs you first: failed workers and workers waiting on a permission lead in the brightest text, working rows follow, and finished rows come last in the quietest. More than three finished rows fold behind one expandable line while anything is still live.
- The sub-agent heading counts finished over total, and a collapsed tile's ring counts only the sub-agents still working.

### Fixes

- A managed worker stopped on a permission prompt shows the needs-input mark instead of looking like it is working.

## Maintenance review

Sub-agent rows in the card and the composer pill are grouped as needs you, working and finished, in creation order within each group, with one text level per group. Finished rows fold when more than three exist beside live work; the fold state is per card and not saved. The pill can now report needs input. Interface only, with no wire or stored-record change. The Bounded worker teams entry and the design guide are updated. One grouping case extends the existing presentation tests. README overview and onboarding are unchanged.
