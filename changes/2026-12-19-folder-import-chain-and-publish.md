### Fixes

- A chat brought in from a folder keeps its conversation's own order even when the file lists records out of order, and a chat whose chain loops or repeats an id is not brought in.
- Bringing in a chat never replaces a file another writer created at the same place a moment earlier.
- A record of any kind is counted as a number in what a copy leaves out, also on the Check screen.

## Maintenance review

The transcript rebuild walks the chain from the last message and writes the kept records oldest first; a loop or a repeated id is refused as `broken-chain`. The copier publishes with a hard link and refuses `already-there` on an existing name. The left-out counters have no prototype. Each change has a test that failed before it. No wire field changes; `broken-chain` is a new refusal code inside the existing free-form reason. README overview and onboarding are unchanged.
