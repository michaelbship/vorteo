### Features

- Bring in conversations: a running import can be stopped. Stop after this one lets the conversation in progress finish and be checked, then the Host leaves the rest; Done counts them apart, and Bring in more offers them again.
- A long import is no longer cut off after an hour: the app keeps waiting while results arrive and gives up only after 15 quiet minutes.

### Maintenance

- New optional request `agent.import.cancel_conversations`, gated on the optional `server_info.features.conversationImportCancel`. Older apps never send it; older Hosts do not advertise it, so the app shows no Stop control. Results already use a plain-string reason, so stopped conversations come back as `skipped` with reason `cancelled` and older apps read them as left out.

## Maintenance review

Updated the Conversation import from the Host's folders and Bring in conversations entries under Projects, devices and interface in the customizations inventory. Daemon: a daemon-wide stop flag per running batch, checked before each conversation, so a cancel from a new connection reaches a run started on a dropped one. Client: `importConversations` takes a stop signal and replaces its one-hour deadline with a 15-minute quiet timer; `sendRequest` gains an optional abort signal. App: Stop control shown only when advertised; stopped conversations counted apart. Tests: one daemon test that fails without the stop check, one client test for the quiet timer and the cancel request, one app test for the stop signal and the stopped count. README overview and onboarding are unchanged. Source only; not installed.
