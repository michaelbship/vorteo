### Fixes

- Show one build queue entry per job when the queue is accessed through symlinked directories.

## Maintenance review

Updated the heavy-job queue inventory to describe how aliases share job identity. Regression coverage checks both directions for existing guards and the canonical path written by new claims. The recovery test fixture now works with the queue's restricted command path.
