### Fixes

- After a reconnect, a workspace or project change could stay missing from the sidebar until it changed again, because the app resumed from the sequence number of a later live update, and some changes are numbered without being pushed to every window. The workspace and project cursors now move only when a read completes, as the agent cursor already did.
- A chat reopened while a history request from before it was released was still pending could be handed that older response. Requests from before and after a release are now kept apart.

## Maintenance review

Client-only fix to the directory sync's workspace and project cursors and to sharing of identical timeline requests; a resume may resend a few entries already received. The feature inventory, README overview and onboarding are unchanged.
