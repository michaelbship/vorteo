### Fixes

- A thread that was in a running turn when the owner answered "Use <account>" now gets that answer once it is idle and still held in the same episode, instead of a second question.
- The Quotas account order card shows the "never move back up the order" line only while moves are on, and calls an account at its limit that resets within 15 minutes "Resets soon" rather than "First with room".
- The daemon stops the account-order question's sweep timer when it closes.
- At start, the daemon withdraws any of its own account-order questions that no decision on file owns, such as after the decision file was lost.

## Maintenance review

The four minor items from Recheck 1 of the account-order review (N1 to N4), on the integration branch. The decision file gains `chosen`, with a default, so an earlier file still reads. The earlier answer applies only while "Ask me" is on, until the episode's reset, and only to threads the move rule still holds; each move re-judges the thread as before. Orphaned questions are recognised by their text and options, as for a late answer. The inventory's old "storage only" account order line is removed: it described the retired per-daemon store. Each fix has a unit test that fails without it.
