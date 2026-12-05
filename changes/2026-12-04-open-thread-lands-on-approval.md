### Fixes

- "Open thread" on a stopped approval opens the thread on the approval itself, with its buttons in view. For Claude approvals it used to say the place could not be found.

## Maintenance review

Issue #660. Two causes, fixed separately. Claude stamps the time on its own approval requests, and the daemon treated a request with a time as fully recorded, so it never saved the timeline position; the daemon now records the position whenever it is missing and still keeps a time that is already there. In the app, a pending approval is always the latest thing in its stopped thread, so "Open thread" now goes to the end of the conversation for an approval instead of jumping to a recorded position, which also covers approvals recorded by an older daemon. Questions keep their recorded position. One agent-manager case covers a request the provider timed, and one case in the open-questions model covers where each kind of target lands. No inventory entry changes. README overview and onboarding are unchanged.
