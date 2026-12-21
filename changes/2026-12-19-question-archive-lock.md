### Fixes

- An agent can no longer archive a thread, or a parent whose archive would take a child with it, while that thread still has an open owner question or an answer not yet delivered. Archiving from the app is unchanged.
- Agents are asked to weigh what waiting costs and how easily a default could be undone before they set a deadline on an owner question, and to ask only from the thread that owns the work.

## Maintenance review

The `archive_agent` tool passes `guardOpenQuestions`; the lifecycle command forwards it to the agent manager, which checks the thread and every child the archive cascade would take (detached children are skipped), first before cancelling a run and again inside the per-thread lifecycle lock. The app's archive path does not pass the option. Tests: a daemon-level suite for live, stored, undelivered-answer, descendant, detached-child, owner and tool cases, and a model case for the block reason. No protocol change. Updated the Open questions inventory entry; the README overview and onboarding are unchanged.
