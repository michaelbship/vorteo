### Fixes

- A worker message that sets the coordinator's mode still lets queued owner messages go first when the coordinator is between turns.

## Maintenance review

Independent review of the mode exemption found that the owner-priority check keyed on deferral, so a batch with a session mode, or a deferred report merged into one, could start the next turn ahead of queued owner messages. Owner priority now has its own flag for every non-interrupt batch; the mode exemption only stops a batch from waiting out a busy turn. The exemption's delivery case now also checks the yield. README overview and onboarding are unchanged.
